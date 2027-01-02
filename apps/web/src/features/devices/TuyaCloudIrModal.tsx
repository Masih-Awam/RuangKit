import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Cloud, RefreshCw, Search, Tv, Wind, X } from 'lucide-react';
import type {
  Device,
  TuyaCloudIrKey,
  TuyaCloudIrOperation,
  TuyaCloudIrRemote,
} from '@ruangkit/contracts';
import {
  listTuyaCloudIrKeysRequest,
  listTuyaCloudIrOperationsRequest,
  listTuyaCloudIrRemotesRequest,
  refreshTuyaCloudIrKeysRequest,
  refreshTuyaCloudIrRemotesRequest,
  sendTuyaCloudIrCommandRequest,
} from '../../shared/infrastructure/authClient.ts';
import { ModalDialog } from '../../shared/ui/ModalDialog.tsx';
import { Pagination, usePagination } from '../../shared/ui/Pagination.tsx';
import { Select } from '../../shared/ui/Select.tsx';
import { TuyaCloudIrLearnView } from './TuyaCloudIrLearnView.tsx';

interface TuyaCloudIrModalProps {
  open: boolean;
  onClose: () => void;
  device: Device | null;
  token: string;
  coreId: string;
}

const CATEGORY_LABELS: Record<number, string> = {
  2: 'TV',
  3: 'Set-Top Box',
  5: 'Air Conditioner',
  8: 'Fan',
  11: 'Custom / DIY',
};

export function formatCloudCategory(categoryId: number): string {
  return CATEGORY_LABELS[categoryId] ?? `Category ${categoryId}`;
}

export const TuyaCloudIrModal: React.FC<TuyaCloudIrModalProps> = ({
  open,
  onClose,
  device,
  token,
  coreId,
}) => {
  const canonicalId = device?.tuyaCanonicalDeviceId ?? '';
  const [view, setView] = useState<'library' | 'detail' | 'learn'>('library');
  const [remotes, setRemotes] = useState<TuyaCloudIrRemote[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedRemote, setSelectedRemote] = useState<TuyaCloudIrRemote | null>(null);
  const [keys, setKeys] = useState<TuyaCloudIrKey[]>([]);
  const [keysLoading, setKeysLoading] = useState(false);
  const [sendStatus, setSendStatus] = useState<string | null>(null);
  const [activeOp, setActiveOp] = useState<TuyaCloudIrOperation | null>(null);

  const [acPower, setAcPower] = useState<'1' | '0'>('1');
  const [acMode, setAcMode] = useState('1');
  const [acTemp, setAcTemp] = useState('24');
  const [acWind, setAcWind] = useState('0');

  const loadCached = useCallback(async () => {
    if (!open || !canonicalId || !token) return;
    setLoading(true);
    setError(null);
    try {
      const [remRes, opRes] = await Promise.all([
        listTuyaCloudIrRemotesRequest(token, coreId, canonicalId),
        listTuyaCloudIrOperationsRequest(token, coreId, canonicalId),
      ]);
      setRemotes(remRes.remotes ?? []);
      const pending = (opRes.operations ?? []).find(
        (o) => o.state === 'waiting' || o.state === 'captured'
      );
      setActiveOp(pending ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load cached Cloud IR remotes.');
    } finally {
      setLoading(false);
    }
  }, [canonicalId, coreId, open, token]);

  useEffect(() => {
    if (!open) return;
    setView('library');
    setSelectedRemote(null);
    setSendStatus(null);
    void loadCached();
  }, [loadCached, open]);

  const handleRefreshRemotes = async () => {
    if (!canonicalId) return;
    setRefreshing(true);
    setError(null);
    try {
      const res = await refreshTuyaCloudIrRemotesRequest(token, coreId, canonicalId);
      setRemotes(res.remotes ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh remotes from Tuya Cloud.');
    } finally {
      setRefreshing(false);
    }
  };

  const openRemoteDetail = async (remote: TuyaCloudIrRemote) => {
    setSelectedRemote(remote);
    setView('detail');
    setSendStatus(null);
    setKeysLoading(true);
    setError(null);
    try {
      const res = await listTuyaCloudIrKeysRequest(token, coreId, canonicalId, remote.remoteId);
      setKeys(res.keys ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load cached keys.');
      setKeys([]);
    } finally {
      setKeysLoading(false);
    }
  };

  const handleRefreshKeys = async () => {
    if (!selectedRemote) return;
    setKeysLoading(true);
    setError(null);
    try {
      const res = await refreshTuyaCloudIrKeysRequest(
        token,
        coreId,
        canonicalId,
        selectedRemote.remoteId
      );
      if (res.remote) setSelectedRemote(res.remote);
      setKeys(res.keys ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh keys from Tuya Cloud.');
    } finally {
      setKeysLoading(false);
    }
  };

  const handleSendKey = async (item: TuyaCloudIrKey) => {
    if (!selectedRemote) return;
    setSendStatus('Sending command to Tuya Cloud…');
    setError(null);
    try {
      await sendTuyaCloudIrCommandRequest(token, coreId, selectedRemote.remoteId, {
        deviceId: canonicalId,
        ...(selectedRemote.isDiy
          ? { keyId: item.keyId }
          : {
              selectedKeyId: item.keyId,
              key: item.key,
              ...(item.vendorKeyId !== undefined ? { keyId: item.vendorKeyId } : {}),
              standardKey: item.standardKey,
            }),
      });
      setSendStatus(`Command "${item.keyName || item.key}" accepted by Tuya Cloud (no physical feedback).`);
    } catch (err) {
      setSendStatus(null);
      setError(err instanceof Error ? err.message : 'Cloud IR command failed.');
    }
  };

  const handleSendAc = async () => {
    if (!selectedRemote) return;
    setSendStatus('Sending AC state to Tuya Cloud…');
    setError(null);
    try {
      await sendTuyaCloudIrCommandRequest(token, coreId, selectedRemote.remoteId, {
        deviceId: canonicalId,
        acCommand: {
          power: Number(acPower),
          ...(acPower === '1' ? { mode: Number(acMode), temp: Number(acTemp), wind: Number(acWind) } : {}),
        },
      });
      setSendStatus('AC state command accepted by Tuya Cloud (virtual status only).');
    } catch (err) {
      setSendStatus(null);
      setError(err instanceof Error ? err.message : 'Cloud IR AC command failed.');
    }
  };

  const filteredRemotes = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return remotes;
    return remotes.filter((r) =>
      [r.remoteName, r.brandName, r.remoteId, formatCloudCategory(r.categoryId)].some((v) =>
        v.toLowerCase().includes(q)
      )
    );
  }, [remotes, search]);

  const pagination = usePagination({
    totalItems: filteredRemotes.length,
    initialPageSize: 12,
    pageSizeOptions: [12, 24, 50],
  });

  const pagedRemotes = useMemo(
    () => pagination.slicePage(filteredRemotes),
    [filteredRemotes, pagination]
  );

  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of remotes) {
      counts.set(r.remoteName, (counts.get(r.remoteName) ?? 0) + 1);
    }
    return counts;
  }, [remotes]);

  if (!open || !device) return null;

  return (
    <ModalDialog open={open} onClose={onClose} ariaLabel="Tuya Cloud IR">
      <div className="w-full max-w-2xl max-h-[90dvh] flex flex-col rounded-[24px] sm:rounded-[26px] border border-border bg-surface shadow-modal overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-border-subtle">
        <div className="flex items-center gap-2.5 min-w-0">
          {view !== 'library' && (
            <button
              type="button"
              onClick={() => setView('library')}
              aria-label="Back to Cloud remotes"
              className="p-1.5 rounded-full hover:bg-surface-muted text-ink-muted hover:text-ink"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Cloud className="w-4 h-4 text-primary shrink-0" />
              <h2 className="text-sm font-bold text-ink truncate">Cloud IR Remotes — {device.name}</h2>
            </div>
            <p className="text-[11px] text-ink-muted">
              Cached Tuya Cloud virtual remotes · Manual refresh only
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="p-1.5 rounded-full hover:bg-surface-muted text-ink-muted hover:text-ink"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-5 overflow-y-auto space-y-4">
        {error && (
          <div role="alert" className="rounded-xl border border-error/30 bg-error-bg px-3 py-2 text-xs text-error">
            {error}
          </div>
        )}

        {view === 'library' && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex-1 min-w-[180px]">
                <Search className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search remotes, brand, or ID…"
                  aria-label="Search Cloud IR remotes"
                  className="w-full rounded-full border border-border-subtle bg-surface-muted/40 pl-8 pr-3 py-1.5 text-xs text-ink"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={refreshing}
                  onClick={() => void handleRefreshRemotes()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-border-subtle text-xs font-semibold text-ink hover:bg-surface-muted disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  {refreshing ? 'Refreshing…' : 'Refresh from Tuya'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedRemote(null);
                    setView('learn');
                  }}
                  className="px-3.5 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold"
                >
                  {activeOp ? 'Resume Learning' : 'Learn New Remote'}
                </button>
              </div>
            </div>

            {loading ? (
              <p className="text-xs text-ink-muted py-6 text-center">Loading cached Cloud remotes…</p>
            ) : pagedRemotes.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-border-subtle p-6 text-center space-y-2">
                <p className="text-xs font-semibold text-ink">
                  {remotes.length === 0 ? 'No cached Cloud remotes yet' : 'No remotes match your search'}
                </p>
                <p className="text-[11px] text-ink-muted">
                  Click Refresh from Tuya to load existing Smart Life remotes, or Learn New Remote to record a DIY remote.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {pagedRemotes.map((rem) => (
                  <div
                    key={rem.remoteId}
                    className="rounded-2xl border border-border-subtle bg-surface-muted/30 p-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        {rem.categoryId === 5 ? (
                          <Wind className="w-3.5 h-3.5 text-primary shrink-0" />
                        ) : (
                          <Tv className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                        )}
                        <span className="text-xs font-bold text-ink truncate">{rem.remoteName}</span>
                      </div>
                      <div className="text-[11px] text-ink-muted truncate mt-0.5">
                        {formatCloudCategory(rem.categoryId)}
                        {rem.brandName ? ` · ${rem.brandName}` : ''}
                        {' · '}
                        {rem.remoteKind === 'unknown' ? 'Unverified' : rem.isDiy ? 'DIY' : 'Preset'}
                        {rem.stale ? ' · Stale' : ''}
                      </div>
                      {(duplicateNames.get(rem.remoteName) ?? 0) > 1 && (
                        <div className="text-[10px] text-ink-muted font-mono truncate">
                          ID: {rem.remoteId}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void openRemoteDetail(rem)}
                      className="px-3 py-1 rounded-full bg-surface border border-border-subtle text-xs font-semibold text-ink hover:border-primary shrink-0"
                    >
                      Open
                    </button>
                  </div>
                ))}
              </div>
            )}

            {filteredRemotes.length > 0 && (
              <Pagination
                page={pagination.page}
                pageSize={pagination.pageSize}
                totalItems={filteredRemotes.length}
                pageCount={pagination.pageCount}
                pageSizeOptions={[12, 24, 50]}
                onPageChange={pagination.setPage}
                onPageSizeChange={pagination.setPageSize}
              />
            )}
          </>
        )}

        {view === 'detail' && selectedRemote && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-border-subtle bg-surface-muted/30 p-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-bold text-ink">{selectedRemote.remoteName}</div>
                <div className="text-[11px] text-ink-muted">
                  {formatCloudCategory(selectedRemote.categoryId)}
                  {selectedRemote.brandName ? ` · ${selectedRemote.brandName}` : ''}
                  {' · '}
                  {selectedRemote.remoteKind === 'unknown' ? 'Unverified Remote Type' : selectedRemote.isDiy ? 'DIY Remote' : 'Vendor Preset'}
                  {' · '}
                  <span className="font-mono">{selectedRemote.remoteId}</span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={keysLoading}
                  onClick={() => void handleRefreshKeys()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-border-subtle text-xs font-semibold text-ink hover:bg-surface-muted disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${keysLoading ? 'animate-spin' : ''}`} />
                  {keys.length === 0 ? 'Load Keys' : 'Refresh Keys'}
                </button>
                {selectedRemote.isDiy && (
                  <button
                    type="button"
                    onClick={() => setView('learn')}
                    className="px-3 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold"
                  >
                    Learn More
                  </button>
                )}
              </div>
            </div>

            {sendStatus && (
              <div className="rounded-xl border border-border-subtle bg-surface-muted/40 px-3 py-2 text-xs text-ink">
                {sendStatus}
              </div>
            )}

            {selectedRemote.remoteKind !== 'unknown' && !selectedRemote.isDiy && selectedRemote.categoryId === 5 && (
              !selectedRemote.keysFetchedAt ? (
                <div className="rounded-2xl border border-border-subtle p-3 text-xs text-ink-muted">
                  Load Keys to verify whether this AC remote supports multi-key scene controls or single-key commands.
                </div>
              ) : selectedRemote.singleAir === true ? (
                <div className="rounded-2xl border border-border-subtle p-3 text-xs text-ink-muted">
                  Single-key AC remote — use the verified keys below to send commands.
                </div>
              ) : (
                <div className="rounded-2xl border border-border-subtle p-3 space-y-3">
                  <div className="text-xs font-semibold text-ink">Preset AC Control</div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <Select
                      value={acPower}
                      onChange={(v) => setAcPower(v as '1' | '0')}
                      options={[{ value: '1', label: 'Power On' }, { value: '0', label: 'Power Off' }]}
                      ariaLabel="Cloud AC Power"
                    />
                    <Select
                      value={acMode}
                      onChange={setAcMode}
                      options={[
                        { value: '0', label: 'Auto' },
                        { value: '1', label: 'Cool' },
                        { value: '2', label: 'Dry' },
                        { value: '3', label: 'Heat' },
                        { value: '4', label: 'Fan' },
                      ]}
                      ariaLabel="Cloud AC Mode"
                    />
                    <Select
                      value={acTemp}
                      onChange={setAcTemp}
                      options={Array.from({ length: 15 }, (_, i) => {
                        const t = String(16 + i);
                        return { value: t, label: `${t}°C` };
                      })}
                      ariaLabel="Cloud AC Temperature"
                    />
                    <Select
                      value={acWind}
                      onChange={setAcWind}
                      options={[
                        { value: '0', label: 'Auto Wind' },
                        { value: '1', label: 'Low' },
                        { value: '2', label: 'Medium' },
                        { value: '3', label: 'High' },
                      ]}
                      ariaLabel="Cloud AC Wind"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => void handleSendAc()}
                      className="px-4 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold"
                    >
                      Send AC Command
                    </button>
                  </div>
                </div>
              )
            )}

            <div className="space-y-2">
              <div className="text-xs font-semibold text-ink">
                {selectedRemote.isDiy ? 'Learned Buttons' : `Available Keys (${keys.length})`}
              </div>
              {keysLoading ? (
                <p className="text-xs text-ink-muted">Loading keys…</p>
              ) : keys.length === 0 ? (
                <p className="text-xs text-ink-muted">
                  No keys cached yet. Click Load Keys to fetch supported keys from Tuya Cloud.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {keys.map((k) => (
                    <button
                      key={k.keyId}
                      type="button"
                      onClick={() => void handleSendKey(k)}
                      className="px-3 py-1.5 rounded-full border border-border-subtle bg-surface hover:border-primary text-xs font-semibold text-ink"
                    >
                      {k.keyName || k.key}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {view === 'learn' && (
          <TuyaCloudIrLearnView
            token={token}
            coreId={coreId}
            deviceId={canonicalId}
            initialOperation={activeOp}
            targetRemote={
              selectedRemote?.isDiy
                ? {
                    remoteId: selectedRemote.remoteId,
                    remoteName: selectedRemote.remoteName,
                    categoryId: selectedRemote.categoryId,
                  }
                : null
            }
            onBack={() => setView(selectedRemote ? 'detail' : 'library')}
            onSaved={() => {
              setActiveOp(null);
              setView('library');
              void handleRefreshRemotes();
            }}
          />
        )}
      </div>
      </div>
    </ModalDialog>
  );
};
