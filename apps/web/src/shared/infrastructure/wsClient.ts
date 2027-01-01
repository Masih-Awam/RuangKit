import {
  createTraceparent,
  type ProblemDetail,
  type WsClientAction,
  type WsClientFrame,
  type WsServerFrame,
} from '@ruangkit/contracts';
import type { AppState } from '@ruangkit/contracts';

export type WsConnectionStatus = 'connecting' | 'open' | 'closed';

export interface WsClientCallbacks {
  onStatus: (status: WsConnectionStatus) => void;
  onState: (state: AppState) => void;
  onProblem: (problem: ProblemDetail, traceparent?: string, action?: WsClientAction) => void;
  onCommandOk?: (action: WsClientAction, traceparent: string) => void;
  onUnauthorized: () => void;
}

type PendingCommand = {
  action: WsClientAction;
  timeoutId: number;
};

const COMMAND_TIMEOUT_MS = 30_000;
const MAX_PENDING_COMMANDS = 100;
const RECONNECT_MAX_DELAY_MS = 10_000;
const RECONNECT_BASE_DELAY_MS = 1_000;

function isRevokedClose(code: number, reason: string): boolean {
  if (code !== 1008) return false;
  const normalized = reason.trim().toLowerCase();
  return (
    normalized === 'session revoked' ||
    normalized === 'session expired' ||
    normalized === 'unauthorized'
  );
}

function localProblem(
  status: number,
  title: string,
  detail: string,
  code: string
): ProblemDetail {
  return {
    type: `https://ruangkit.io/problems/${code}`,
    title,
    status,
    detail,
    errorCode: code,
  };
}

export class RuangKitWsClient {
  private ws: WebSocket | null = null;
  private token: string | null = null;
  private closedByClient = false;
  private authenticated = false;
  private unauthorizedNotified = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private pongTimeoutTimer: number | null = null;
  private readonly pendingCommands = new Map<string, PendingCommand>();

  constructor(private readonly callbacks: WsClientCallbacks) {}

  connect(token: string): void {
    this.clearTimers();
    const oldSocket = this.ws;
    this.detachSocket(oldSocket);
    this.ws = null;
    if (oldSocket && (oldSocket.readyState === WebSocket.OPEN || oldSocket.readyState === WebSocket.CONNECTING)) {
      try { oldSocket.close(1000, 'Reconnecting'); } catch { /* ignore */ }
    }
    this.rejectAllPending(
      localProblem(409, 'Disconnected', 'Connection was reset before server confirmation.', 'ws-reconnect')
    );
    this.token = token;
    this.closedByClient = false;
    this.authenticated = false;
    this.unauthorizedNotified = false;
    this.reconnectAttempt = 0;
    this.openSocket();
  }

  disconnect(): void {
    this.closedByClient = true;
    this.token = null;
    this.authenticated = false;
    this.rejectAllPending(
      localProblem(
        409,
        'Disconnected',
        'Signed out before the server confirmed this command.',
        'ws-disconnected'
      )
    );
    this.clearTimers();
    const socket = this.ws;
    this.detachSocket(socket);
    this.ws = null;
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      socket.close(1000, 'Client sign out');
    }
    this.callbacks.onStatus('closed');
  }

  sendCommand(action: WsClientAction, data: Record<string, unknown> = {}): string {
    const traceparent = createTraceparent();
    const frame: WsClientFrame = {
      id: `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'command',
      traceparent,
      payload: { action, data },
    };

    if (this.closedByClient || !this.token) {
      this.callbacks.onProblem(
        localProblem(
          401,
          'Not signed in',
          'Sign in again before sending this command.',
          'ws-not-authenticated'
        ),
        traceparent,
        action
      );
      return traceparent;
    }

    const socket = this.ws;
    if (!socket || !this.authenticated || socket.readyState !== WebSocket.OPEN) {
      this.callbacks.onProblem(
        localProblem(
          503,
          'Connection not ready',
          'Server connection is not ready. Wait for reconnection, then retry this action.',
          'ws-not-connected'
        ),
        traceparent,
        action
      );
      return traceparent;
    }

    if (this.pendingCommands.size >= MAX_PENDING_COMMANDS) {
      this.callbacks.onProblem(
        localProblem(
          429,
          'Too many pending commands',
          'Wait for pending commands to finish before sending more.',
          'ws-command-overflow'
        ),
        traceparent,
        action
      );
      return traceparent;
    }

    const timeoutId = window.setTimeout(() => {
      const pending = this.pendingCommands.get(traceparent);
      if (!pending) return;
      this.pendingCommands.delete(traceparent);
      this.callbacks.onProblem(
        localProblem(
          504,
          'Command timeout',
          'No server confirmation was received in time. Check latest state before retrying.',
          'ws-command-timeout'
        ),
        traceparent,
        pending.action
      );
    }, COMMAND_TIMEOUT_MS);
    this.pendingCommands.set(traceparent, { action, timeoutId });

    try {
      socket.send(JSON.stringify(frame));
    } catch {
      window.clearTimeout(timeoutId);
      this.pendingCommands.delete(traceparent);
      this.callbacks.onProblem(
        localProblem(
          503,
          'Connection not ready',
          'Command could not be sent. Check connection and retry.',
          'ws-send-failed'
        ),
        traceparent,
        action
      );
    }
    return traceparent;
  }

  private openSocket(): void {
    if (!this.token || this.closedByClient) return;
    this.clearTimers();
    this.callbacks.onStatus('connecting');

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws || this.closedByClient) return;
      const authFrame: WsClientFrame = {
        id: `auth-${Date.now()}`,
        type: 'auth',
        traceparent: createTraceparent(),
        payload: { token: this.token ?? undefined },
      };
      try {
        ws.send(JSON.stringify(authFrame));
      } catch {
        ws.close(4000, 'Auth send failed');
        return;
      }

      this.pingTimer = window.setInterval(() => {
        if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
        const ping: WsClientFrame = {
          id: `ping-${Date.now()}`,
          type: 'ping',
          traceparent: createTraceparent(),
        };
        try {
          ws.send(JSON.stringify(ping));
        } catch {
          ws.close(4000, 'Ping failed');
          return;
        }
        if (this.pongTimeoutTimer !== null) window.clearTimeout(this.pongTimeoutTimer);
        this.pongTimeoutTimer = window.setTimeout(() => {
          if (this.ws === ws && this.authenticated) ws.close(4000, 'Pong timeout');
        }, 10_000);
      }, 25000);
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      let frame: WsServerFrame;
      try {
        frame = JSON.parse(String(event.data)) as WsServerFrame;
      } catch {
        return;
      }
      if (!frame || typeof frame !== 'object' || typeof (frame as { type?: unknown }).type !== 'string') {
        return;
      }

      if (frame.type === 'auth:ok') {
        this.authenticated = true;
        this.reconnectAttempt = 0;
        this.callbacks.onStatus('open');
        const payload = frame.payload as { state?: AppState };
        if (payload?.state) this.callbacks.onState(payload.state);
        this.requestStateSync(ws);
        return;
      }

      if (frame.type === 'state:snapshot' || frame.type === 'telemetry:delta') {
        if (!this.authenticated) return;
        const payload = frame.payload as { state?: AppState };
        if (payload?.state) this.callbacks.onState(payload.state);
        return;
      }

      if (frame.type === 'command:ok') {
        const pending = this.pendingCommands.get(frame.traceparent);
        if (!pending) return;
        window.clearTimeout(pending.timeoutId);
        this.pendingCommands.delete(frame.traceparent);
        this.callbacks.onCommandOk?.(pending.action, frame.traceparent);
        return;
      }

      if (frame.type === 'pong') {
        if (this.pongTimeoutTimer !== null) window.clearTimeout(this.pongTimeoutTimer);
        this.pongTimeoutTimer = null;
        return;
      }

      if (frame.type === 'problem') {
        const problem = frame.payload as ProblemDetail;
        const pending = this.pendingCommands.get(frame.traceparent);
        if (pending) {
          window.clearTimeout(pending.timeoutId);
          this.pendingCommands.delete(frame.traceparent);
        }
        if (problem?.status === 401) {
          this.handleUnauthorized();
          return;
        }
        if (pending) {
          this.callbacks.onProblem(problem, frame.traceparent, pending.action);
        }
        // Ignore uncorrelated non-auth problems to avoid stale/global false errors.
      }
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.clearTimers();
      this.detachSocket(ws);
      this.ws = null;
      this.authenticated = false;
      this.callbacks.onStatus('closed');

      if (this.closedByClient || !this.token) {
        this.rejectAllPending(
          localProblem(409, 'Disconnected', 'Connection closed before server confirmation.', 'ws-disconnected')
        );
        return;
      }

      if (isRevokedClose(ev.code, ev.reason || '')) {
        this.rejectAllPending(
          localProblem(401, 'Session ended', 'Session is no longer valid. Sign in again.', 'ws-unauthorized')
        );
        this.closedByClient = true;
        this.token = null;
        if (!this.unauthorizedNotified) {
          this.unauthorizedNotified = true;
          this.callbacks.onUnauthorized();
        }
        return;
      }

      this.rejectAllPending(
        localProblem(
          503,
          'Connection lost',
          'Connection to server was lost before confirmation. Check latest state before retrying.',
          'ws-connection-lost'
        )
      );

      // Reconnect after auth timeout/rate-limit/server restarts/network loss.
      const baseDelay = Math.min(
        RECONNECT_MAX_DELAY_MS,
        RECONNECT_BASE_DELAY_MS * 2 ** Math.min(this.reconnectAttempt, 4)
      );
      const delay = Math.round(baseDelay * (0.9 + Math.random() * 0.2));
      this.reconnectAttempt += 1;
      this.reconnectTimer = window.setTimeout(() => this.openSocket(), delay);
    };
  }

  private requestStateSync(ws: WebSocket): void {
    if (this.ws !== ws || ws.readyState !== WebSocket.OPEN || !this.authenticated) return;
    const frame: WsClientFrame = {
      id: `sync-${Date.now()}`,
      type: 'state:sync',
      traceparent: createTraceparent(),
    };
    try {
      ws.send(JSON.stringify(frame));
    } catch {
      // auth:ok snapshot already applied; sync is best-effort.
    }
  }

  private rejectAllPending(problem: ProblemDetail): void {
    for (const [traceparent, pending] of this.pendingCommands.entries()) {
      window.clearTimeout(pending.timeoutId);
      this.callbacks.onProblem(problem, traceparent, pending.action);
    }
    this.pendingCommands.clear();
  }

  private handleUnauthorized(): void {
    this.authenticated = false;
    this.closedByClient = true;
    this.clearTimers();
    this.rejectAllPending(
      localProblem(401, 'Session ended', 'Session is no longer valid. Sign in again.', 'ws-unauthorized')
    );
    const socket = this.ws;
    this.detachSocket(socket);
    this.ws = null;
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      try {
        socket.close(1000, 'Unauthorized');
      } catch {
        // ignore
      }
    }
    if (!this.unauthorizedNotified) {
      this.unauthorizedNotified = true;
      this.callbacks.onUnauthorized();
    }
  }

  private detachSocket(socket: WebSocket | null): void {
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.pongTimeoutTimer !== null) {
      window.clearTimeout(this.pongTimeoutTimer);
      this.pongTimeoutTimer = null;
    }
  }
}
