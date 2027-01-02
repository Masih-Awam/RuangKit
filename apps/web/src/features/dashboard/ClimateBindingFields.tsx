import React, { useEffect, useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { AppState, TuyaIrRemote } from '@ruangkit/contracts';
import { listTuyaIrRemotesRequest } from '../../shared/infrastructure/authClient.ts';
import { Pagination, usePagination } from '../../shared/ui/Pagination.tsx';
import { Select } from '../../shared/ui/Select.tsx';
import {
  buildClimateControlCandidates,
  hasTemperatureSensor,
  isIrBlaster,
  type IrRemoteValidationState,
} from './climateBindingHelpers.ts';
import type { ClimateCardConfig } from './dashboardLayoutModel.ts';

const CANDIDATE_PAGE_SIZES = [12, 24, 50] as const;

interface ClimateBindingFieldsProps {
  state: AppState;
  token?: string | null;
  draft: ClimateCardConfig;
  setDraft: React.Dispatch<React.SetStateAction<ClimateCardConfig>>;
  onRemoteValidationChange?: (validation: IrRemoteValidationState) => void;
  onOpenDevices?: () => void;
}

export const ClimateBindingFields: React.FC<ClimateBindingFieldsProps> = ({
  state,
  token = null,
  draft,
  setDraft,
  onRemoteValidationChange,
  onOpenDevices,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [remotes, setRemotes] = useState<TuyaIrRemote[]>([]);
  const [remotesLoading, setRemotesLoading] = useState(false);
  const [remotesError, setRemotesError] = useState<string | null>(null);

  const candidates = useMemo(
    () => buildClimateControlCandidates(state.devices, state.cores),
    [state.devices, state.cores]
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredCandidates = useMemo(() => {
    if (!normalizedQuery) return candidates;
    return candidates.filter((c) =>
      [
        c.device.name,
        c.integrationLabel,
        c.coreName,
        c.connectivityLabel,
        c.routeLabel,
        c.device.tuyaDeviceId ?? '',
        c.device.id,
      ].some((v) => v.toLowerCase().includes(normalizedQuery))
    );
  }, [candidates, normalizedQuery]);

  const pagination = usePagination({
    totalItems: filteredCandidates.length,
    initialPageSize: 12,
    pageSizeOptions: CANDIDATE_PAGE_SIZES,
  });

  const pagedCandidates = useMemo(
    () => pagination.slicePage(filteredCandidates),
    [filteredCandidates, pagination]
  );

  const selectedCandidate = useMemo(() => {
    if (draft.sourceKind === 'none' || !draft.deviceId) return undefined;
    return candidates.find(
      (c) => c.device.id === draft.deviceId && (!draft.coreId || c.device.coreId === draft.coreId)
    );
  }, [candidates, draft.coreId, draft.deviceId, draft.sourceKind]);

  const selectedBlaster = useMemo(() => {
    if (draft.sourceKind !== 'ir' || !draft.deviceId) return undefined;
    const match = state.devices.find(
      (d) => d.id === draft.deviceId && (!draft.coreId || d.coreId === draft.coreId)
    );
    return match && isIrBlaster(match) ? match : undefined;
  }, [draft.coreId, draft.deviceId, draft.sourceKind, state.devices]);

  const effectiveCoreId =
    selectedBlaster?.tuyaCanonicalCoreId ||
    selectedBlaster?.coreId ||
    draft.coreId ||
    state.activeCoreId ||
    state.cores[0]?.id ||
    '';

  const sensorCandidates = useMemo(
    () => state.devices.filter(hasTemperatureSensor),
    [state.devices]
  );

  useEffect(() => {
    if (draft.sourceKind !== 'ir' || !selectedBlaster?.tuyaCanonicalDeviceId || !effectiveCoreId) {
      setRemotes([]);
      setRemotesError(null);
      setRemotesLoading(false);
      onRemoteValidationChange?.({ loading: false, error: null, validRemoteIds: [] });
      return;
    }
    if (!token) {
      setRemotes([]);
      setRemotesError('Sign in required to verify learned IR remotes.');
      setRemotesLoading(false);
      onRemoteValidationChange?.({
        loading: false,
        error: 'Sign in required to verify learned IR remotes.',
        validRemoteIds: [],
      });
      return;
    }
    const controller = new AbortController();
    const canonicalId = selectedBlaster.tuyaCanonicalDeviceId;
    setRemotesLoading(true);
    setRemotesError(null);
    onRemoteValidationChange?.({ loading: true, error: null, validRemoteIds: [] });
    listTuyaIrRemotesRequest(token, effectiveCoreId, canonicalId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        const owned = res.remotes.filter((r) => r.deviceId === canonicalId);
        setRemotes(owned);
        onRemoteValidationChange?.({
          loading: false,
          error: null,
          validRemoteIds: owned.map((r) => r.id),
        });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : 'Failed to load IR remotes.';
        setRemotes([]);
        setRemotesError(message);
        onRemoteValidationChange?.({
          loading: false,
          error: message,
          validRemoteIds: [],
        });
      })
      .finally(() => {
        if (!controller.signal.aborted) setRemotesLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [
    draft.sourceKind,
    effectiveCoreId,
    onRemoteValidationChange,
    selectedBlaster?.tuyaCanonicalDeviceId,
    token,
  ]);

  const coreNameById = useMemo(
    () => new Map(state.cores.map((c) => [c.id, c.name])),
    [state.cores]
  );

  return (
    <div className="space-y-3">
      <div className="rounded-2xl bg-surface-subtle p-3.5 space-y-3">
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-ink-muted">Card Name</span>
          <input
            type="text"
            aria-label="Climate card name"
            maxLength={64}
            value={draft.name}
            onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
            placeholder="Home Climate"
            className="w-full rounded-2xl bg-surface px-3.5 py-2 text-xs text-ink border border-border-strong focus:outline-none focus:ring-2 focus:ring-focus"
          />
        </label>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-ink-muted">Control Device</span>
            <span className="text-[10px] text-ink-muted">
              {selectedCandidate
                ? `${selectedCandidate.device.name} · ${selectedCandidate.routeLabel}`
                : draft.sourceKind === 'none'
                  ? 'Unbound'
                  : 'Unavailable binding'}
            </span>
          </div>

          {draft.sourceKind !== 'none' && !selectedCandidate && (
            <p role="alert" className="text-[11px] text-warning rounded-xl bg-warning-bg border border-warning-border px-3 py-2">
              Previously bound device is unavailable. Choose another Control Device or Unbound.
            </p>
          )}

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              aria-label="Search control devices"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                pagination.resetPage();
              }}
              placeholder="Search devices by name, Core, or integration…"
              className="w-full rounded-2xl bg-surface pl-8 pr-8 py-2 text-xs text-ink border border-border-strong focus:outline-none focus:ring-2 focus:ring-focus"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear control device search"
                onClick={() => {
                  setSearchQuery('');
                  pagination.resetPage();
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div
            role="listbox"
            aria-label="Control device candidates"
            className="max-h-56 overflow-y-auto overscroll-contain rounded-2xl border border-border bg-surface divide-y divide-border"
          >
            <button
              type="button"
              role="option"
              aria-selected={draft.sourceKind === 'none'}
              onClick={() =>
                setDraft((prev) => ({
                  ...prev,
                  sourceKind: 'none',
                  coreId: undefined,
                  deviceId: undefined,
                  remoteId: undefined,
                  remoteName: undefined,
                }))
              }
              className={`w-full text-left px-3 py-2.5 text-xs transition-colors ${
                draft.sourceKind === 'none'
                  ? 'bg-selected text-ink font-semibold'
                  : 'hover:bg-surface-subtle text-ink'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span>Unbound (no device)</span>
                <span className="text-[10px] text-ink-muted">Monitor only</span>
              </div>
            </button>

            {pagedCandidates.length === 0 ? (
              <p className="px-3 py-3 text-[11px] text-ink-muted">
                {normalizedQuery
                  ? `No matching devices for "${searchQuery.trim()}".`
                  : 'No climate or IR devices found across your Cores.'}
              </p>
            ) : (
              pagedCandidates.map((c) => {
                const isSelected =
                  draft.sourceKind !== 'none' &&
                  draft.deviceId === c.device.id &&
                  (!draft.coreId || c.device.coreId === draft.coreId);
                return (
                  <button
                    key={c.device.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={!c.supported}
                    disabled={!c.supported}
                    onClick={() => {
                      if (!c.supported) return;
                      const nextSourceKind = c.sourceKind === 'ir' ? 'ir' : 'native';
                      setDraft((prev) => ({
                        ...prev,
                        sourceKind: nextSourceKind,
                        coreId: c.device.coreId || undefined,
                        deviceId: c.device.id,
                        remoteId:
                          nextSourceKind === 'ir' && prev.deviceId === c.device.id
                            ? prev.remoteId
                            : undefined,
                        remoteName:
                          nextSourceKind === 'ir' && prev.deviceId === c.device.id
                            ? prev.remoteName
                            : undefined,
                      }));
                    }}
                    className={`w-full text-left px-3 py-2.5 transition-colors ${
                      !c.supported
                        ? 'opacity-60 cursor-not-allowed bg-surface'
                        : isSelected
                          ? 'bg-selected'
                          : 'hover:bg-surface-subtle'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-ink truncate">{c.device.name}</span>
                      <span
                        className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          c.supported
                            ? 'bg-secondary text-ink'
                            : 'bg-disabled text-disabled-ink'
                        }`}
                      >
                        {c.routeLabel}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[10px] text-ink-muted truncate">
                      {c.integrationLabel} · {c.coreName} · {c.connectivityLabel}
                    </div>
                    {!c.supported && c.reason && (
                      <div className="mt-1 text-[10px] text-warning leading-snug">{c.reason}</div>
                    )}
                  </button>
                );
              })
            )}
          </div>

          <Pagination
            page={pagination.page}
            pageCount={pagination.pageCount}
            pageSize={pagination.pageSize}
            totalItems={filteredCandidates.length}
            pageSizeOptions={CANDIDATE_PAGE_SIZES}
            onPageChange={pagination.setPage}
            onPageSizeChange={pagination.setPageSize}
            hideWhenSinglePage
            ariaLabel="Control device candidates pagination"
          />
        </div>

        {selectedBlaster && (
          <div className="space-y-1.5 pt-1">
            <span className="block text-[11px] font-medium text-ink-muted">
              Learned IR Remote
            </span>
            {remotesLoading ? (
              <p className="text-[11px] text-ink-muted">Loading IR remotes…</p>
            ) : remotesError ? (
              <p role="alert" className="text-[11px] text-error">
                {remotesError}
              </p>
            ) : remotes.length === 0 ? (
              <div className="rounded-xl bg-surface px-3 py-2.5 border border-border space-y-2">
                <p className="text-[11px] text-ink-muted">
                  No learned IR remotes on {selectedBlaster.name} yet. Create one in Devices → Open
                  IR Remote.
                </p>
                {onOpenDevices && (
                  <button
                    type="button"
                    onClick={onOpenDevices}
                    className="px-3 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-[11px] font-semibold text-ink transition-colors"
                  >
                    Open Devices to Learn IR
                  </button>
                )}
              </div>
            ) : (
              <>
                {draft.remoteId && !remotes.some((r) => r.id === draft.remoteId) && (
                  <p role="alert" className="text-[11px] text-warning">
                    Previously bound IR remote is missing on {selectedBlaster.name}. Select an
                    existing remote or choose Unbound.
                  </p>
                )}
                <Select
                  ariaLabel="IR remote"
                  value={draft.remoteId ?? ''}
                  onChange={(nextRemoteId) => {
                    const found = remotes.find((r) => r.id === nextRemoteId);
                    setDraft((prev) => ({
                      ...prev,
                      remoteId: nextRemoteId || undefined,
                      remoteName: found?.name,
                    }));
                  }}
                  options={[
                    { value: '', label: 'Select IR remote…' },
                    ...remotes.map((r) => ({ value: r.id, label: r.name })),
                  ]}
                />
              </>
            )}
          </div>
        )}
      </div>

      <div className="rounded-2xl bg-surface-subtle p-3.5 space-y-1.5">
        <span className="block text-[11px] font-medium text-ink-muted">
          Room Temperature Sensor (Optional)
        </span>
        <Select
          ariaLabel="Temperature sensor"
          value={draft.sensorDeviceId ?? ''}
          onChange={(nextSensorId) => {
            const sensor = sensorCandidates.find((s) => s.id === nextSensorId);
            setDraft((prev) => ({
              ...prev,
              sensorDeviceId: nextSensorId || undefined,
              sensorCoreId: sensor?.coreId,
            }));
          }}
          options={[
            { value: '', label: 'None (no room sensor)' },
            ...sensorCandidates.map((s) => {
              const coreName = s.coreId ? coreNameById.get(s.coreId) : undefined;
              return {
                value: s.id,
                label: coreName ? `${coreName} · ${s.name} (°C)` : `${s.name} (°C)`,
              };
            }),
          ]}
        />
      </div>
    </div>
  );
};
