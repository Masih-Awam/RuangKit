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
  private readonly pendingQueue: WsClientFrame[] = [];
  private readonly pendingCommandActions = new Map<string, WsClientAction>();

  constructor(private readonly callbacks: WsClientCallbacks) {}

  connect(token: string): void {
    this.clearTimers();
    if (this.ws) { this.ws.onclose = null; this.ws.onmessage = null; this.ws.close(); this.ws = null; }
    this.token = token;
    this.closedByClient = false;
    this.authenticated = false;
    this.unauthorizedNotified = false;
    this.openSocket();
  }

  disconnect(): void {
    this.closedByClient = true;
    this.token = null;
    this.authenticated = false;
    this.pendingQueue.length = 0;
    this.pendingCommandActions.clear();
    this.clearTimers();
    if (this.ws) {
      this.ws.close(1000, 'Client sign out');
      this.ws = null;
    }
    this.callbacks.onStatus('closed');
  }

  sendCommand(action: WsClientAction, data: Record<string, unknown> = {}): string {
    const frame: WsClientFrame = {
      id: `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'command',
      traceparent: createTraceparent(),
      payload: { action, data },
    };
    this.pendingCommandActions.set(frame.traceparent, action);
    this.sendOrQueue(frame);
    return frame.traceparent;
  }

  private openSocket(): void {
    if (!this.token || this.closedByClient) return;
    this.clearTimers();
    this.callbacks.onStatus('connecting');

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.reconnectAttempt = 0;
      const authFrame: WsClientFrame = {
        id: `auth-${Date.now()}`,
        type: 'auth',
        traceparent: createTraceparent(),
        payload: { token: this.token ?? undefined },
      };
      ws.send(JSON.stringify(authFrame));

      this.pingTimer = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          const ping: WsClientFrame = {
            id: `ping-${Date.now()}`,
            type: 'ping',
            traceparent: createTraceparent(),
          };
          ws.send(JSON.stringify(ping));
          if (this.pongTimeoutTimer !== null) window.clearTimeout(this.pongTimeoutTimer);
          this.pongTimeoutTimer = window.setTimeout(() => {
            if (this.ws === ws && this.authenticated) ws.close(4000, 'Pong timeout');
          }, 10_000);
        }
      }, 25000);
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      try {
        const frame = JSON.parse(String(event.data)) as WsServerFrame;
        if (frame.type === 'auth:ok') {
          this.authenticated = true;
          this.callbacks.onStatus('open');
          const payload = frame.payload as { state?: AppState };
          if (payload.state) this.callbacks.onState(payload.state);
          while (this.pendingQueue.length > 0) {
            const queued = this.pendingQueue.shift();
            if (queued && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify(queued));
            }
          }
        } else if (frame.type === 'state:snapshot' || frame.type === 'telemetry:delta') {
          const payload = frame.payload as { state?: AppState };
          if (payload.state) this.callbacks.onState(payload.state);
        } else if (frame.type === 'command:ok') {
          const payload = frame.payload as { action?: WsClientAction };
          this.pendingCommandActions.delete(frame.traceparent);
          if (payload?.action) {
            this.callbacks.onCommandOk?.(payload.action, frame.traceparent);
          }
        } else if (frame.type === 'pong') {
          if (this.pongTimeoutTimer !== null) window.clearTimeout(this.pongTimeoutTimer);
          this.pongTimeoutTimer = null;
        } else if (frame.type === 'problem') {
          const problem = frame.payload as ProblemDetail;
          const action = this.pendingCommandActions.get(frame.traceparent);
          this.pendingCommandActions.delete(frame.traceparent);
          if (problem.status === 401) {
            this.authenticated = false;
            this.closedByClient = true;
            if (!this.unauthorizedNotified) { this.unauthorizedNotified = true; this.callbacks.onUnauthorized(); }
          } else if (action) {
            this.callbacks.onProblem(problem, frame.traceparent, action);
          } else {
            this.callbacks.onProblem(problem);
          }
        }
      } catch {
        // Ignore malformed server frame
      }
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.clearTimers();
      this.ws = null;
      this.authenticated = false;
      this.callbacks.onStatus('closed');
      if (ev.code === 1008) {
        if (!this.unauthorizedNotified) { this.unauthorizedNotified = true; this.callbacks.onUnauthorized(); }
        return;
      }
      if (!this.closedByClient && this.token) {
        const baseDelay = Math.min(10000, 1000 * 2 ** Math.min(this.reconnectAttempt, 4));
        const delay = Math.round(baseDelay * (0.9 + Math.random() * 0.2));
        this.reconnectAttempt += 1;
        this.reconnectTimer = window.setTimeout(() => this.openSocket(), delay);
      }
    };
  }

  private sendOrQueue(frame: WsClientFrame): void {
    if (this.ws && this.authenticated && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(frame));
    } else {
      if (this.pendingQueue.length >= 100) this.pendingQueue.shift();
      this.pendingQueue.push(frame);
    }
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
