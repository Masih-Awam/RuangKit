/**
 * Shared Observability contracts for structured logs, W3C spans, and Explorer APIs.
 * Zero framework dependencies.
 */

export const OBSERVABILITY_RETENTION_DAYS = 7;
export const OBSERVABILITY_RETENTION_MS = OBSERVABILITY_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export const OBSERVABILITY_SEVERITIES = ['debug', 'info', 'warn', 'error', 'fatal'] as const;
export type ObservabilitySeverity = (typeof OBSERVABILITY_SEVERITIES)[number];

export const OBSERVABILITY_SOURCES = [
  'app',
  'http',
  'ws',
  'job',
  'mqtt',
  'core',
  'nexus',
  'browser',
] as const;
export type ObservabilitySource = (typeof OBSERVABILITY_SOURCES)[number];

export const OBSERVABILITY_SCOPES = ['workspace', 'actor', 'operator'] as const;
export type ObservabilityScope = (typeof OBSERVABILITY_SCOPES)[number];

export const OBSERVABILITY_SPAN_KINDS = [
  'http',
  'auth',
  'db',
  'ws',
  'job',
  'core_http',
  'mqtt',
  'nexus',
] as const;
export type ObservabilitySpanKind = (typeof OBSERVABILITY_SPAN_KINDS)[number];

export type ObservabilitySpanStatus = 'ok' | 'error';

export type ObservabilityMetadataValue = string | number | boolean | null;
export type ObservabilityMetadata = Record<string, ObservabilityMetadataValue>;

export interface ObservabilityErrorCause {
  type: string;
  message: string;
}

export interface ObservabilityLogEvent {
  eventId: string;
  occurredAt: string;
  ingestedAt?: string;
  severity: ObservabilitySeverity;
  source: ObservabilitySource;
  eventName: string;
  message: string;
  errorType?: string;
  causeChain?: ObservabilityErrorCause[];
  stack?: string;
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  traceparent?: string;
  requestId?: string;
  workspaceId?: string;
  actorUserId?: string;
  scope: ObservabilityScope;
  method?: string;
  routeTemplate?: string;
  status?: number;
  durationMs?: number;
  coreId?: string;
  metadata?: ObservabilityMetadata;
  originLabel?: 'app' | 'core_event' | 'browser_untrusted';
}

export interface ObservabilitySpan {
  spanId: string;
  parentSpanId?: string;
  traceId: string;
  traceparent?: string;
  workspaceId?: string;
  actorUserId?: string;
  scope: ObservabilityScope;
  kind: ObservabilitySpanKind;
  name: string;
  status: ObservabilitySpanStatus;
  statusCode?: number;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  errorType?: string;
  errorMessage?: string;
  attributes?: ObservabilityMetadata;
  isRemoteObserved?: boolean;
}

export interface ObservabilityLogsQuery {
  from?: string;
  to?: string;
  severity?: ObservabilitySeverity[];
  source?: ObservabilitySource[];
  search?: string;
  traceId?: string;
  cursor?: string;
  limit?: number;
}

export interface ObservabilityLogsResponse {
  items: ObservabilityLogEvent[];
  nextCursor: string | null;
  retentionDays: number;
  retentionCutoffAt: string;
  clampedToRetention: boolean;
  sampled: boolean;
  partialReason?: string;
}

export interface ObservabilityTraceSummary {
  traceId: string;
  rootSpanName: string;
  rootKind: ObservabilitySpanKind;
  startedAt: string;
  durationMs: number;
  status: ObservabilitySpanStatus;
  statusCode?: number;
  spanCount: number;
  errorLogCount: number;
  hasCoreEvents: boolean;
  isSampled: boolean;
}

export interface ObservabilityTracesResponse {
  items: ObservabilityTraceSummary[];
  nextCursor: string | null;
  retentionDays: number;
  retentionCutoffAt: string;
  clampedToRetention: boolean;
  sampled: boolean;
}

export interface ObservabilityTraceDetailResponse {
  traceId: string;
  spans: ObservabilitySpan[];
  logs: ObservabilityLogEvent[];
  retentionDays: number;
  retentionCutoffAt: string;
  incomplete: boolean;
  incompleteReasons: string[];
  coreDiagnosticsAvailable: boolean;
}

export interface ObservabilitySummaryResponse {
  windowHours: number;
  retentionDays: number;
  retentionCutoffAt: string;
  totalLogs: number;
  errorLogs: number;
  warnLogs: number;
  totalSpans: number;
  errorSpans: number;
  p95DurationMs: number | null;
  sampled: boolean;
  sampleRate: number;
  droppedLogs: number;
  droppedSpans: number;
  queueDepth: number;
  maxQueueDepth: number;
}

export interface ClientErrorReportRequest {
  message: string;
  name?: string;
  stack?: string;
  route?: string;
  component?: string;
  traceId?: string;
  timestamp?: string;
}
