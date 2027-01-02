import React from 'react';
import { X } from 'lucide-react';
import { ModalDialog } from './ModalDialog.tsx';

export const Skeleton: React.FC<{ className?: string; style?: React.CSSProperties }> = ({
  className = '',
  style,
}) => <span aria-hidden="true" className={`rk-skeleton block ${className}`} style={style} />;

export type SkeletonVariant = 'dashboard' | 'cards' | 'list' | 'chart' | 'form';

interface ShapeProps {
  label?: string;
  className?: string;
}

export const DashboardSkeleton: React.FC<ShapeProps> = ({
  label = 'Loading dashboard',
  className = '',
}) => (
  <div
    role="status"
    aria-busy="true"
    aria-label={label}
    data-loading-shape="dashboard"
    className={`flex min-h-0 flex-1 flex-col gap-4 ${className}`}
  >
    <div aria-hidden="true" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="rk-card p-5 space-y-3 min-h-[168px]">
          <div className="flex items-center gap-3">
            <Skeleton className="h-10 w-10 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-3 w-1/2 rounded-full" />
              <Skeleton className="h-2.5 w-1/3 rounded-full" />
            </div>
          </div>
          <Skeleton className="h-14 w-full rounded-2xl" />
          <Skeleton className="h-2.5 w-2/3 rounded-full" />
        </div>
      ))}
    </div>
  </div>
);

export const DeviceCardsSkeleton: React.FC<ShapeProps> = ({
  label = 'Loading device cards',
  className = '',
}) => (
  <div
    role="status"
    aria-busy="true"
    aria-label={label}
    data-loading-shape="cards"
    className={`space-y-5 pb-24 md:pb-6 ${className}`}
  >
    <div aria-hidden="true" className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-7 w-28 rounded-full" />
        <Skeleton className="h-9 w-32 rounded-full" />
      </div>
      <div className="flex gap-1.5">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-8 w-16 rounded-full" />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="rk-card p-5 space-y-4">
            <div className="flex items-center gap-3">
              <Skeleton className="h-10 w-10 rounded-full" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3 w-2/3 rounded-full" />
                <Skeleton className="h-2.5 w-1/2 rounded-full" />
              </div>
              <Skeleton className="h-6 w-10 rounded-full" />
            </div>
            <Skeleton className="h-10 w-full rounded-2xl" />
            <Skeleton className="h-2.5 w-1/2 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  </div>
);

export const TableListSkeleton: React.FC<ShapeProps> = ({
  label = 'Loading list',
  className = '',
}) => (
  <div
    role="status"
    aria-busy="true"
    aria-label={label}
    data-loading-shape="list"
    className={`space-y-4 ${className}`}
  >
    <div aria-hidden="true" className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-7 w-32 rounded-full" />
        <Skeleton className="h-9 w-24 rounded-full" />
      </div>
      <div className="rk-card divide-y divide-border overflow-hidden">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex items-center gap-3 px-5 py-4">
            <Skeleton className="h-8 w-8 rounded-full shrink-0" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-3 w-1/3 rounded-full" />
              <Skeleton className="h-2.5 w-1/2 rounded-full" />
            </div>
            <Skeleton className="h-6 w-16 rounded-full shrink-0" />
          </div>
        ))}
      </div>
    </div>
  </div>
);

export const ChartSkeleton: React.FC<ShapeProps> = ({
  label = 'Loading chart',
  className = '',
}) => (
  <div
    role="status"
    aria-busy="true"
    aria-label={label}
    data-loading-shape="chart"
    className={`space-y-5 ${className}`}
  >
    <div aria-hidden="true" className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div className="space-y-2">
          <Skeleton className="h-7 w-24 rounded-full" />
          <Skeleton className="h-3 w-32 rounded-full" />
        </div>
        <Skeleton className="h-9 w-24 rounded-full" />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {Array.from({ length: 3 }, (_, index) => (
          <Skeleton key={index} className="h-20 w-full rounded-[24px]" />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rk-card p-5 lg:col-span-8">
          <Skeleton className="mb-4 h-4 w-36 rounded-full" />
          <div className="flex h-44 items-end gap-2 pt-4">
            {Array.from({ length: 8 }, (_, index) => (
              <Skeleton
                key={index}
                className="flex-1 rounded-xl"
                style={{ height: `${35 + ((index * 23) % 55)}%` }}
              />
            ))}
          </div>
        </div>
        <div className="rk-card p-5 space-y-3 lg:col-span-4">
          <Skeleton className="h-4 w-24 rounded-full" />
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-16 w-full rounded-2xl" />
          ))}
        </div>
      </div>
    </div>
  </div>
);

export const FormSkeleton: React.FC<ShapeProps> = ({
  label = 'Loading panel',
  className = '',
}) => (
  <div
    role="status"
    aria-busy="true"
    aria-label={label}
    data-loading-shape="form"
    className={`space-y-4 ${className}`}
  >
    <div aria-hidden="true" className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-6 w-40 rounded-full" />
        <Skeleton className="h-3 w-64 max-w-full rounded-full" />
      </div>
      <div className="rk-card p-5 space-y-4">
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className="space-y-1.5">
            <Skeleton className="h-2.5 w-24 rounded-full" />
            <Skeleton className="h-10 w-full rounded-2xl" />
          </div>
        ))}
        <div className="flex justify-end gap-2 pt-1">
          <Skeleton className="h-9 w-24 rounded-full" />
          <Skeleton className="h-9 w-28 rounded-full" />
        </div>
      </div>
    </div>
  </div>
);

export const RouteSkeleton: React.FC<{ variant?: SkeletonVariant }> = ({
  variant = 'list',
}) => {
  switch (variant) {
    case 'dashboard':
      return <DashboardSkeleton />;
    case 'cards':
      return <DeviceCardsSkeleton />;
    case 'chart':
      return <ChartSkeleton />;
    case 'form':
      return <FormSkeleton />;
    default:
      return <TableListSkeleton />;
  }
};

export const ModalSkeleton: React.FC<{ label?: string; onClose: () => void }> = ({
  label = 'Loading dialog',
  onClose,
}) => (
  <ModalDialog open onClose={onClose} ariaLabel={label} ariaBusy>
    <div
      data-loading-shape="modal"
      className="w-full max-w-md space-y-4 rounded-[24px] border border-border bg-surface p-5 shadow-modal sm:rounded-[26px] sm:p-6"
    >
        <div className="flex items-center justify-between gap-3">
          <div aria-hidden="true" className="flex items-center gap-2.5">
            <Skeleton className="h-9 w-9 rounded-full" />
            <div className="space-y-2">
              <Skeleton className="h-4 w-28 rounded-full" />
              <Skeleton className="h-2.5 w-36 rounded-full" />
            </div>
          </div>
          <button
            type="button"
            data-dialog-focus
            onClick={onClose}
            aria-label="Close dialog"
            className="flex h-8 w-8 items-center justify-center rounded-full text-ink-muted hover:bg-surface-subtle hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div role="status" aria-label={label} className="space-y-3">
          <div aria-hidden="true" className="space-y-3">
            {Array.from({ length: 3 }, (_, index) => (
              <div key={index} className="space-y-1.5">
                <Skeleton className="h-2.5 w-20 rounded-full" />
                <Skeleton className="h-10 w-full rounded-2xl" />
              </div>
            ))}
          </div>
          <div aria-hidden="true" className="flex justify-end gap-2 pt-1">
            <Skeleton className="h-9 w-24 rounded-full" />
            <Skeleton className="h-9 w-28 rounded-full" />
          </div>
        </div>
      </div>
  </ModalDialog>
);

export const LazyChunkError: React.FC<{
  label: string;
  onClose: () => void;
  onReload?: () => void;
  closeLabel?: string;
  modal?: boolean;
}> = ({ label, onClose, onReload, closeLabel = 'Close', modal = true }) => {
  const reload = onReload ?? (() => window.location.reload());

  if (!modal) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-error-border bg-error-bg px-4 py-3 text-xs text-error"
      >
        <span>{label}</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-surface px-3 py-1.5 text-[11px] font-semibold text-ink border border-border-strong"
          >
            {closeLabel}
          </button>
          <button
            type="button"
            onClick={reload}
            className="rounded-full bg-primary px-3 py-1.5 text-[11px] font-semibold text-on-primary"
          >
            Reload page
          </button>
        </div>
      </div>
    );
  }

  return (
    <ModalDialog open role="alertdialog" onClose={onClose} ariaLabel={label}>
      <div className="w-full max-w-sm space-y-3 rounded-2xl border border-border bg-surface p-5 text-center shadow-modal">
        <p className="text-sm font-semibold text-ink">{label}</p>
        <p className="text-xs text-ink-muted">
          Reload the page to load this dialog again, or close it to continue.
        </p>
        <div className="flex flex-wrap justify-center gap-2 pt-1">
          <button
            type="button"
            data-dialog-focus
            onClick={onClose}
            className="rounded-full bg-secondary px-3.5 py-1.5 text-xs font-semibold text-ink hover:bg-secondary-hover"
          >
            {closeLabel}
          </button>
          <button
            type="button"
            onClick={reload}
            className="rounded-full bg-primary px-3.5 py-1.5 text-xs font-semibold text-on-primary hover:bg-primary-hover"
          >
            Reload page
          </button>
        </div>
      </div>
    </ModalDialog>
  );
};

export const AuthBootSkeleton: React.FC<{ label?: string }> = ({
  label = 'Checking your session',
}) => (
  <main
    role="status"
    aria-busy="true"
    aria-label={label}
    data-loading-shape="auth"
    className="flex min-h-dvh items-center justify-center overflow-x-clip bg-canvas p-3 sm:p-6"
  >
    <div
      aria-hidden="true"
      className="my-auto grid w-full max-w-[920px] grid-cols-1 items-stretch gap-4 sm:gap-5 lg:grid-cols-12"
    >
      <div className="relative min-h-[164px] overflow-hidden rounded-[24px] bg-secondary sm:min-h-[240px] sm:rounded-[28px] lg:col-span-6 lg:min-h-[460px]">
        <Skeleton className="absolute inset-0 h-full w-full rounded-none opacity-70" />
      </div>
      <div className="rk-card flex flex-col justify-center gap-4 p-5 sm:p-8 lg:col-span-6">
        <Skeleton className="h-10 w-full rounded-full" />
        <Skeleton className="h-6 w-32 rounded-full" />
        <div className="space-y-3">
          <Skeleton className="h-10 w-full rounded-2xl" />
          <Skeleton className="h-10 w-full rounded-2xl" />
          <Skeleton className="h-11 w-full rounded-full" />
        </div>
      </div>
    </div>
  </main>
);
