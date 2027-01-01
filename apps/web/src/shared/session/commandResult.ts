import type { ProblemDetail, WsClientAction } from '@ruangkit/contracts';

/** Correlated WebSocket command acknowledgement or problem for form retention. */
export interface WsCommandResult {
  seq: number;
  action: WsClientAction;
  traceparent: string;
  ok: boolean;
  problem?: ProblemDetail;
}
