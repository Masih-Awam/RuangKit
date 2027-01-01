import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, GitBranch, X } from 'lucide-react';
import type { ObservabilityLogEvent } from '@ruangkit/contracts';

interface LogDetailDrawerProps {
  log: ObservabilityLogEvent | null;
  copiedId: string | null;
  onCopyTraceId: (traceId: string) => void;
  onOpenTrace: (traceId: string) => void;
  onClose: () => void;
  mode?: 'split' | 'mobile-fullscreen';
}

function formatLocalTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

const LogDetailContent: React.FC<Omit<LogDetailDrawerProps, 'mode'> & { log: ObservabilityLogEvent }> = ({
  log,
  copiedId,
  onCopyTraceId,
  onOpenTrace,
  onClose,
}) => (
  <div className="flex flex-col h-full min-h-0 bg-surface">
    <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2 shrink-0">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] font-mono uppercase px-1.5 py-0.5 rounded bg-secondary text-ink font-semibold">
            {log.severity}
          </span>
          <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-surface-subtle border border-border text-ink-muted">
            {log.source}
          </span>
          {log.originLabel && log.originLabel !== 'app' && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-info-bg text-info border border-info-border">
              {log.originLabel}
            </span>
          )}
          <span className="text-[10px] font-mono text-ink-muted">{log.scope}</span>
        </div>
        <h3 className="text-xs font-bold font-mono text-ink mt-1 truncate" title={log.eventName}>
          {log.eventName}
        </h3>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close detail drawer"
        className="w-7 h-7 rounded-lg bg-secondary hover:bg-secondary-hover text-ink flex items-center justify-center shrink-0"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>

    <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 bg-surface-subtle rounded-lg p-2.5 border border-border">
        <div>
          <div className="text-[10px] uppercase tracking-wide text-ink-muted">Local Time</div>
          <div className="font-mono text-[11px] text-ink mt-0.5">{formatLocalTimestamp(log.occurredAt)}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wide text-ink-muted">Occurred (UTC)</div>
          <div className="font-mono text-[11px] text-ink-muted mt-0.5 break-all">{log.occurredAt}</div>
        </div>
        {log.method && (
          <div className="sm:col-span-2">
            <div className="text-[10px] uppercase tracking-wide text-ink-muted">HTTP / Route</div>
            <div className="font-mono text-[11px] text-ink mt-0.5 break-all">
              {log.method} {log.routeTemplate || ''} {log.status ? `(${log.status})` : ''}
            </div>
          </div>
        )}
        {log.coreId && (
          <div className="sm:col-span-2">
            <div className="text-[10px] uppercase tracking-wide text-ink-muted">Core Node</div>
            <div className="font-mono text-[11px] text-ink mt-0.5 break-all">{log.coreId}</div>
          </div>
        )}
      </div>

      {log.traceId && (
        <div className="flex flex-wrap items-center justify-between gap-2 bg-surface-subtle rounded-lg p-2.5 border border-border">
          <div className="min-w-0 flex-1">
            <div className="text-[10px] uppercase tracking-wide text-ink-muted">Trace ID</div>
            <div className="font-mono text-[11px] text-ink truncate" title={log.traceId}>
              {log.traceId}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onCopyTraceId(log.traceId!)}
              className="px-2 py-1 rounded-lg bg-secondary hover:bg-secondary-hover text-ink text-[11px] font-semibold flex items-center gap-1"
            >
              {copiedId === log.traceId ? <Check className="w-3 h-3 text-success" /> : <Copy className="w-3 h-3" />}
              {copiedId === log.traceId ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={() => onOpenTrace(log.traceId!)}
              className="px-2.5 py-1 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-[11px] font-semibold flex items-center gap-1"
            >
              <GitBranch className="w-3 h-3" />
              View Trace
            </button>
          </div>
        </div>
      )}

      <div>
        <div className="text-[10px] font-semibold text-ink-muted uppercase tracking-wide mb-1">
          {log.errorType ? `Exception (${log.errorType})` : 'Message'}
        </div>
        <div className="p-2.5 rounded-lg bg-surface-subtle border border-border text-ink whitespace-pre-wrap break-words font-mono text-[11px]">
          {log.message}
        </div>
      </div>

      {log.causeChain && log.causeChain.length > 0 && (
        <div>
          <div className="text-[10px] font-semibold text-ink-muted uppercase tracking-wide mb-1">
            Cause Chain ({log.causeChain.length})
          </div>
          <div className="space-y-1">
            {log.causeChain.map((cause, idx) => (
              <div
                key={`${cause.type}-${idx}`}
                className="p-2 rounded-lg bg-error-bg border border-error-border text-error font-mono text-[11px] break-words"
                style={{ marginLeft: `${Math.min(idx, 3) * 8}px` }}
              >
                <span className="opacity-70 mr-1.5">{idx + 1}.</span>
                <span className="font-bold">{cause.type}:</span> {cause.message}
              </div>
            ))}
          </div>
        </div>
      )}

      {log.stack && (
        <div>
          <div className="text-[10px] font-semibold text-ink-muted uppercase tracking-wide mb-1">
            Sanitized Stack Trace
          </div>
          <pre className="p-2.5 rounded-lg bg-surface-subtle border border-border text-[11px] font-mono text-ink max-h-56 overflow-y-auto overflow-x-auto whitespace-pre leading-relaxed">
            {log.stack}
          </pre>
        </div>
      )}

      {log.metadata && Object.keys(log.metadata).length > 0 && (
        <div>
          <div className="text-[10px] font-semibold text-ink-muted uppercase tracking-wide mb-1">
            Metadata
          </div>
          <pre className="p-2.5 rounded-lg bg-surface-subtle border border-border text-[11px] font-mono text-ink max-h-40 overflow-y-auto overflow-x-auto">
            {JSON.stringify(log.metadata, null, 2)}
          </pre>
        </div>
      )}
    </div>
  </div>
);

export const LogDetailDrawer: React.FC<LogDetailDrawerProps> = ({
  log,
  copiedId,
  onCopyTraceId,
  onOpenTrace,
  onClose,
  mode = 'mobile-fullscreen',
}) => {
  useEffect(() => {
    if (!log) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [log, onClose]);

  if (!log) return null;

  if (mode === 'split') {
    return (
      <aside
        aria-label="Log event details"
        className="hidden lg:flex flex-col rounded-xl border border-border bg-surface overflow-hidden max-h-[640px] sticky top-3"
      >
        <LogDetailContent
          log={log}
          copiedId={copiedId}
          onCopyTraceId={onCopyTraceId}
          onOpenTrace={onOpenTrace}
          onClose={onClose}
        />
      </aside>
    );
  }

  const modal = (
    <div
      className="lg:hidden fixed inset-0 z-[100] bg-surface flex flex-col overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label="Log event details"
    >
      <LogDetailContent
        log={log}
        copiedId={copiedId}
        onCopyTraceId={onCopyTraceId}
        onOpenTrace={onOpenTrace}
        onClose={onClose}
      />
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
};
