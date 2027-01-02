import React, { useEffect, useMemo, useState } from 'react';
import type { AppState, TuyaIrRemote } from '@ruangkit/contracts';
import { listTuyaIrRemotesRequest } from '../../shared/infrastructure/authClient.ts';
import { Select } from '../../shared/ui/Select.tsx';
import {
  hasTemperatureSensor,
  isIrBlaster,
  isNativeClimateDevice,
  type IrRemoteValidationState,
} from './climateBindingHelpers.ts';
import type { ClimateCardConfig, ClimateSourceKind } from './dashboardLayoutModel.ts';

interface ClimateBindingFieldsProps {
  state: AppState;
  token?: string | null;
  draft: ClimateCardConfig;
  setDraft: React.Dispatch<React.SetStateAction<ClimateCardConfig>>;
  onRemoteValidationChange?: (validation: IrRemoteValidationState) => void;
}

export const ClimateBindingFields: React.FC<ClimateBindingFieldsProps> = ({
  state,
  token = null,
  draft,
  setDraft,
  onRemoteValidationChange,
}) => {
  const [remotes, setRemotes] = useState<TuyaIrRemote[]>([]);
  const [remotesLoading, setRemotesLoading] = useState(false);
  const [remotesError, setRemotesError] = useState<string | null>(null);

  const effectiveCoreId = draft.coreId || state.activeCoreId || state.cores[0]?.id || '';

  const nativeCandidates = useMemo(
    () =>
      state.devices.filter(
        (d) => isNativeClimateDevice(d) && (!effectiveCoreId || d.coreId === effectiveCoreId)
      ),
    [effectiveCoreId, state.devices]
  );

  const irBlasters = useMemo(
    () =>
      state.devices.filter(
        (d) => isIrBlaster(d) && (!effectiveCoreId || d.coreId === effectiveCoreId)
      ),
    [effectiveCoreId, state.devices]
  );

  const selectedBlaster = useMemo(
    () =>
      draft.sourceKind === 'ir' && draft.deviceId
        ? irBlasters.find((d) => d.id === draft.deviceId)
        : undefined,
    [draft.deviceId, draft.sourceKind, irBlasters]
  );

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
    listTuyaIrRemotesRequest(
      token,
      selectedBlaster.tuyaCanonicalCoreId || effectiveCoreId,
      canonicalId,
      controller.signal
    )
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
    selectedBlaster?.tuyaCanonicalCoreId,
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

        <div className="space-y-1">
          <span className="block text-[11px] font-medium text-ink-muted">Control Source</span>
          <Select
            ariaLabel="Climate control source"
            value={draft.sourceKind}
            onChange={(next) => {
              const kind = next as ClimateSourceKind;
              setDraft((prev) => ({
                ...prev,
                sourceKind: kind,
                coreId: kind === 'none' ? undefined : prev.coreId || effectiveCoreId || undefined,
                deviceId: undefined,
                remoteId: undefined,
                remoteName: undefined,
              }));
            }}
            options={[
              { value: 'none', label: 'Unbound (no device)' },
              { value: 'native', label: 'Native Climate Device' },
              { value: 'ir', label: 'Local IR Blaster' },
            ]}
          />
        </div>

        {draft.sourceKind !== 'none' && (
          <div className="space-y-2.5 pt-1">
            {state.cores.length > 0 && (
              <div className="space-y-1">
                <span className="block text-[11px] font-medium text-ink-muted">Core</span>
                <Select
                  ariaLabel="Climate Core"
                  value={effectiveCoreId}
                  onChange={(nextCoreId) =>
                    setDraft((prev) => ({
                      ...prev,
                      coreId: nextCoreId,
                      deviceId: undefined,
                      remoteId: undefined,
                      remoteName: undefined,
                    }))
                  }
                  options={state.cores.map((core) => ({
                    value: core.id,
                    label: `${core.name} (${core.status})`,
                  }))}
                />
              </div>
            )}

            {draft.sourceKind === 'native' && (
              <div className="space-y-1">
                <span className="block text-[11px] font-medium text-ink-muted">
                  Native Climate Device
                </span>
                {nativeCandidates.length === 0 ? (
                  <p className="text-[11px] text-ink-muted rounded-xl bg-surface px-3 py-2 border border-border">
                    No native climate devices on this Core. Connect one in Devices or use a Local IR
                    Blaster.
                  </p>
                ) : (
                  <Select
                    ariaLabel="Climate device"
                    value={draft.deviceId ?? ''}
                    onChange={(nextDeviceId) =>
                      setDraft((prev) => ({
                        ...prev,
                        coreId: effectiveCoreId || undefined,
                        deviceId: nextDeviceId || undefined,
                      }))
                    }
                    options={[
                      { value: '', label: 'Select climate device…' },
                      ...nativeCandidates.map((d) => ({
                        value: d.id,
                        label: `${d.name} (${d.online ? 'Online' : 'Offline'})`,
                      })),
                    ]}
                  />
                )}
              </div>
            )}

            {draft.sourceKind === 'ir' && (
              <>
                <div className="space-y-1">
                  <span className="block text-[11px] font-medium text-ink-muted">
                    Local IR Blaster
                  </span>
                  {irBlasters.length === 0 ? (
                    <p className="text-[11px] text-ink-muted rounded-xl bg-surface px-3 py-2 border border-border">
                      No Local IR blasters on this Core. Enroll a Tuya Local IR device first.
                    </p>
                  ) : (
                    <Select
                      ariaLabel="IR blaster"
                      value={draft.deviceId ?? ''}
                      onChange={(nextDeviceId) =>
                        setDraft((prev) => ({
                          ...prev,
                          coreId: effectiveCoreId || undefined,
                          deviceId: nextDeviceId || undefined,
                          remoteId: undefined,
                          remoteName: undefined,
                        }))
                      }
                      options={[
                        { value: '', label: 'Select IR blaster…' },
                        ...irBlasters.map((d) => ({
                          value: d.id,
                          label: `${d.name} (${d.online ? 'Online' : 'Offline'})`,
                        })),
                      ]}
                    />
                  )}
                </div>

                {selectedBlaster && (
                  <div className="space-y-1">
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
                      <p className="text-[11px] text-ink-muted rounded-xl bg-surface px-3 py-2 border border-border">
                        No learned IR remotes on {selectedBlaster.name} yet. Create one in Devices →
                        Open IR Remote.
                      </p>
                    ) : (
                      <>
                        {draft.remoteId && !remotes.some((r) => r.id === draft.remoteId) && (
                          <p role="alert" className="text-[11px] text-warning">
                            Previously bound IR remote is missing on {selectedBlaster.name}. Select
                            an existing remote or choose Unbound.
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
