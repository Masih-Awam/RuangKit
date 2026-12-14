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
}

export const ToastContainer: React.FC<ToastContainerProps> = ({ toasts, onDismiss }) => {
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
          ? 'border-[#F7C6C2] bg-[#FFF8F7] text-[#B42318] dark:border-[#6E2A25] dark:bg-[#291716] dark:text-[#FCA5A5]'
          : isSuccess
          ? 'border-[#CBE8BA] bg-[#F5FBF1] text-[#2F6616] dark:border-[#2E4F20] dark:bg-[#172614] dark:text-[#A3E635]'
          : isWarn
          ? 'border-[#FDE1B2] bg-[#FFFBF2] text-[#9A5B00] dark:border-[#5C4417] dark:bg-[#261E11] dark:text-[#FCD34D]'
          : 'border-[#DCE5DD] bg-white text-[#142217] dark:border-[#2A362F] dark:bg-[#161E1A] dark:text-[#EEF4EF]';

        return (
          <div
            key={t.id}
            role={isError ? 'alert' : 'status'}
            className={`pointer-events-auto rounded-2xl border shadow-[0_12px_32px_rgba(16,28,18,0.14)] px-3.5 py-3 flex items-start gap-2.5 transition-all ${ringClass}`}
          >
            <span className="mt-0.5 shrink-0">
              {isError || isWarn ? (
                <AlertCircle className="w-4 h-4" />
              ) : isSuccess ? (
                <CheckCircle2 className="w-4 h-4" />
              ) : (
                <Info className="w-4 h-4 text-[#559129] dark:text-[#8CE63C]" />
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
                <div className="mt-1 inline-block px-2 py-0.5 rounded-full bg-black/5 dark:bg-white/10 text-[10px] font-mono">
                  Trace: {t.traceId}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              aria-label="Dismiss notification"
              className="w-6 h-6 rounded-full hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-center shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
