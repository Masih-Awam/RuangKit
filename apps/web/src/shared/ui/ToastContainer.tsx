import React from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export interface ToastItem {
  id: string;
  tone: 'success' | 'info' | 'warning' | 'error';
  title: string;
  message?: string;
  traceId?: string;
}

interface ToastContainerProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
  onInspectTrace?: (traceId: string) => void;
}

export const ToastContainer: React.FC<ToastContainerProps> = ({ toasts, onDismiss, onInspectTrace }) => {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed top-4 right-4 z-[70] flex flex-col gap-2.5 w-[min(360px,calc(100vw-2rem))] pointer-events-none"
    >
      {toasts.map((t) => {
        const isError = t.tone === 'error';
        const isSuccess = t.tone === 'success';
        const isWarn = t.tone === 'warning';
        const ringClass = isError
          ? 'border-error-border bg-error-bg text-error'
          : isSuccess
          ? 'border-success-border bg-success-bg text-success'
          : isWarn
          ? 'border-warning-border bg-warning-bg text-warning'
          : 'border-info-border bg-info-bg text-info';

        return (
          <div
            key={t.id}
            role={isError ? 'alert' : 'status'}
            className={`pointer-events-auto rounded-2xl border shadow-toast px-3.5 py-3 flex items-start gap-2.5 transition-all ${ringClass}`}
          >
            <span className="mt-0.5 shrink-0">
              {isError || isWarn ? (
                <AlertCircle className="w-4 h-4" />
              ) : isSuccess ? (
                <CheckCircle2 className="w-4 h-4" />
              ) : (
                <Info className="w-4 h-4 text-info" />
              )}
            </span>

            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold leading-snug">{t.title}</div>
              {t.message && (
                <div className="text-[11px] opacity-85 mt-0.5 break-words leading-snug">
                  {t.message}
                </div>
              )}
              {t.traceId && (
                onInspectTrace ? (
                  <button
                    type="button"
                    onClick={() => onInspectTrace(t.traceId!)}
                    className="mt-1 inline-block px-2 py-0.5 rounded-full bg-ink/10 hover:bg-ink/20 text-[10px] font-mono underline"
                  >
                    Trace: {t.traceId}
                  </button>
                ) : (
                  <div className="mt-1 inline-block px-2 py-0.5 rounded-full bg-ink/5 dark:bg-ink/10 text-[10px] font-mono">
                    Trace: {t.traceId}
                  </div>
                )
              )}
            </div>

            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              aria-label="Dismiss notification"
              className="w-6 h-6 rounded-full hover:bg-ink/10 flex items-center justify-center shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
