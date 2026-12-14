import {
  createTraceparent,
  type ProblemDetail,
  type WsClientAction,
  type WsClientFrame,
  type WsServerFrame,
} from '../domain/standards';
import type { AppState } from '../types/iot';

export type WsConnectionStatus = 'connecting' | 'open' | 'closed';

export interface WsClientCallbacks {
  onStatus: (status: WsConnectionStatus) => void;
  onState: (state: AppState) => void;
  onProblem: (problem: ProblemDetail) => void;
  onCommandOk?: (action: WsClientAction, traceparent: string) => void;
  onUnauthorized: () => void;
}

export class RuangKitWsClient {
  private ws: WebSocket | null = null;
  private token: string | null = null;
  private closedByClient = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private readonly pendingQueue: WsClientFrame[] = [];

  constructor(private readonly callbacks: WsClientCallbacks) {}

  connect(token: string): void {
    this.token = token;
    this.closedByClient = false;
    this.openSocket();
  }

  disconnect(): void {
    this.closedByClient = true;
    this.token = null;
    this.pendingQueue.length = 0;
    this.clearTimers();
    if (this.ws) {
      this.ws.close(1000, 'Client sign out');
      this.ws = null;
    }
    this.callbacks.onStatus('closed');
  }

  sendCommand(action: WsClientAction, data: Record<string, unknown> = {}): void {
    const frame: WsClientFrame = {
      id: `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'command',
      traceparent: createTraceparent(),
      payload: { action, data },
    };
    this.sendOrQueue(frame);
  }

  private openSocket(): void {
    if (!this.token || this.closedByClient) return;
    this.clearTimers();
    this.callbacks.onStatus('connecting');

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    this.ws = ws;

    ws.onopen = () => {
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
        }
      }, 25000);
    };

    ws.onmessage = (event) => {
      try {
        const frame = JSON.parse(String(event.data)) as WsServerFrame;
        if (frame.type === 'auth:ok') {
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
          if (payload?.action) {
            this.callbacks.onCommandOk?.(payload.action, frame.traceparent);
          }
        } else if (frame.type === 'problem') {
          const problem = frame.payload as ProblemDetail;
          if (problem.status === 401) {
            this.callbacks.onUnauthorized();
          } else {
            this.callbacks.onProblem(problem);
          }
        }
      } catch {
        // Ignore malformed server frame
      }
    };

    ws.onclose = (ev) => {
      this.clearTimers();
      this.ws = null;
      this.callbacks.onStatus('closed');
      if (ev.code === 1008) {
        this.callbacks.onUnauthorized();
        return;
      }
      if (!this.closedByClient && this.token) {
        const delay = Math.min(10000, 1000 * 2 ** Math.min(this.reconnectAttempt, 4));
        this.reconnectAttempt += 1;
        this.reconnectTimer = window.setTimeout(() => this.openSocket(), delay);
      }
    };
  }

  private sendOrQueue(frame: WsClientFrame): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(frame));
    } else {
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
  }
}
