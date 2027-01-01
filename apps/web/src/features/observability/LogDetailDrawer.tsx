import React, { useEffect } from 'react';
import { Check, Copy, GitBranch, X } from 'lucide-react';
import type { ObservabilityLogEvent } from '@ruangkit/contracts';

interface LogDetailDrawerProps {
  log: ObservabilityLogEvent | null;
  copiedId: string | null;
  onCopyTraceId: (traceId: string) => void;
  onOpenTrace: (traceId: string) => void;
  onClose: () => void;
}

export const LogDetailDrawer: React.FC<LogDetailDrawerProps> = ({
  log,
  copiedId,
  onCopyTraceId,
  onOpenTrace,
  onClose,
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

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-overlay backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Log event details"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl h-full bg-surface border-l border-border shadow-modal flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-border flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-mono uppercase px-2 py-0.5 rounded-full bg-secondary text-ink font-semibold">
                {log.severity}
              </span>
              <span className="text-xs font-mono px-2 py-0.5 rounded-full bg-surface-subtle border border-border text-ink-muted">
                {log.source}
              </span>
              {log.originLabel && log.originLabel !== 'app' && (
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-info-bg text-info border border-info-border">
                  {log.originLabel}
                </span>
              )}
              <span className="text-[11px] font-mono text-ink-muted">{log.scope}</span>
            </div>
            <h2 className="text-sm font-bold text-ink mt-1 truncate">{log.eventName}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close detail drawer"
            className="w-8 h-8 rounded-full bg-secondary hover:bg-secondary-hover text-ink flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-surface-subtle rounded-xl p-3 border border-border">
            <div>
              <div className="text-[11px] text-ink-muted">Occurred (UTC)</div>
              <div className="font-mono text-ink mt-0.5">{log.occurredAt}</div>
            </div>
            {log.ingestedAt && log.ingestedAt !== log.occurredAt && (
              <div>
                <div className="text-[11px] text-ink-muted">Ingested (UTC)</div>
                <div className="font-mono text-ink mt-0.5">{log.ingestedAt}</div>
              </div>
            )}
            {log.method && (
              <div>
                <div className="text-[11px] text-ink-muted">HTTP / Route</div>
                <div className="font-mono text-ink mt-0.5">
                  {log.method} {log.routeTemplate || ''} {log.status ? `(${log.status})` : ''}
                </div>
              </div>
            )}
            {log.coreId && (
              <div>
                <div className="text-[11px] text-ink-muted">Core Node</div>
                <div className="font-mono text-ink mt-0.5">{log.coreId}</div>
              </div>
            )}
          </div>

          {log.traceId && (
            <div className="flex flex-wrap items-center justify-between gap-2 bg-surface-subtle rounded-xl p-3 border border-border">
              <div className="min-w-0">
                <div className="text-[11px] text-ink-muted">Trace ID</div>
                <div className="font-mono text-ink truncate">{log.traceId}</div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onCopyTraceId(log.traceId!)}
                  className="px-2.5 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink font-semibold flex items-center gap-1"
                >
                  {copiedId === log.traceId ? <Check className="w-3.5 h-3.5 text-success" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedId === log.traceId ? 'Copied' : 'Copy'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onOpenTrace(log.traceId!);
                    onClose();
                  }}
                  className="px-2.5 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary font-semibold flex items-center gap-1"
                >
                  <GitBranch className="w-3.5 h-3.5" />
                  View Trace
                </button>
              </div>
            </div>
          )}

          <div>
            <div className="text-[11px] font-semibold text-ink-muted uppercase tracking-wide mb-1">
              {log.errorType ? `Exception (${log.errorType})` : 'Message'}
            </div>
            <div className="p-3 rounded-xl bg-surface-subtle border border-border text-ink whitespace-pre-wrap break-words font-mono">
              {log.message}
            </div>
          </div>

          {log.causeChain && log.causeChain.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold text-ink-muted uppercase tracking-wide mb-1">
                Cause Chain
              </div>
              <div className="space-y-1.5">
                {log.causeChain.map((cause, idx) => (
                  <div key={`${cause.type}-${idx}`} className="p-2.5 rounded-xl bg-error-bg border border-error-border text-error font-mono">
                    <span className="font-bold">{cause.type}:</span> {cause.message}
                  </div>
                ))}
              </div>
            </div>
          )}

          {log.stack && (
            <div>
              <div className="text-[11px] font-semibold text-ink-muted uppercase tracking-wide mb-1">
                Sanitized Stack Trace
              </div>
              <pre className="p-3 rounded-xl bg-surface-subtle border border-border text-[11px] font-mono text-ink overflow-x-auto whitespace-pre-wrap break-words">
                {log.stack}
              </pre>
            </div>
          )}

          {log.metadata && Object.keys(log.metadata).length > 0 && (
            <div>
              <div className="text-[11px] font-semibold text-ink-muted uppercase tracking-wide mb-1">
                Context Metadata
              </div>
              <div className="rounded-xl border border-border overflow-hidden">
                {Object.entries(log.metadata).map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between gap-3 px-3 py-2 border-b last:border-b-0 border-border bg-surface-subtle">
                    <span className="font-mono text-ink-muted">{k}</span>
                    <span className="font-mono text-ink truncate">{String(v)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
