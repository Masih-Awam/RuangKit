import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, RefreshCw, Server, Trash2, X } from 'lucide-react';
import type { CoreNode } from '../../types/iot';

interface CoreConnectModalProps {
  open: boolean;
  mode: 'add' | 'edit';
  coreNode?: CoreNode;
  cloudCoreKeys?: string[];
  canRemove: boolean;
  onClose: () => void;
  onAdd: (payload: {
    name: string;
    url?: string;
    token?: string;
    coreKey?: string;
    transportMode: 'http' | 'cloud-mqtt' | 'hybrid';
  }) => void;
  onConfigure: (payload: {
    coreId?: string;
    name?: string;
    url?: string;
    token?: string;
    coreKey?: string;
    transportMode: 'http' | 'cloud-mqtt' | 'hybrid';
  }) => void;
  onSync: (coreId?: string) => void;
  onRemove: (coreId: string) => void;
  onNotifyError: (title: string, message?: string) => void;
}

export const CoreConnectModal: React.FC<CoreConnectModalProps> = ({
  open,
  mode,
  coreNode,
  cloudCoreKeys = [],
  canRemove,
  onClose,
  onAdd,
  onConfigure,
  onSync,
  onRemove,
  onNotifyError,
}) => {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [coreKey, setCoreKey] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const isLegacyMqttOnlyEdit = mode === 'edit' && coreNode?.transportMode === 'cloud-mqtt';

  useEffect(() => {
    if (!open) return;
    setFieldErrors({});
    setShowToken(false);
    if (mode === 'add') {
      setName('');
      setUrl('');
      setToken('');
      setCoreKey('');
    } else if (coreNode) {
      setName(coreNode.name);
      setUrl(coreNode.urlSet && coreNode.urlDisplay ? coreNode.urlDisplay : '');
      setToken('');
      setCoreKey(coreNode.coreKey ?? '');
    }
  }, [open, mode, coreNode]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    const cleanName = name.trim();
    const cleanUrl = url.trim();
    const cleanToken = token.trim();
    const cleanKey = coreKey.trim();

    if (mode === 'add' && cleanName.length < 2) {
      errs.name = 'Core name min 2 characters.';
    }

    if (isLegacyMqttOnlyEdit) {
      if (!cleanUrl && !cleanKey) {
        errs.url = 'Enter Core Domain URL.';
      }
    } else if (!cleanUrl) {
      errs.url = 'Core Domain URL required.';
    }

    if (cleanUrl && (mode === 'add' || !coreNode?.tokenSet) && !cleanToken) {
      errs.token = 'Bearer token required for Core Domain URL.';
    }

    if (isLegacyMqttOnlyEdit && cleanKey && !/^[a-zA-Z0-9_-]{3,48}$/.test(cleanKey)) {
      errs.coreKey = 'Core Key must be 3-48 chars [a-zA-Z0-9_-].';
    }

    if (Object.keys(errs).length > 0) {
      const first = Object.values(errs)[0];
      setFieldErrors(errs);
      onNotifyError('Invalid Core form', first);
      return;
    }

    const resolvedKey = mode === 'edit' ? cleanKey : '';
    const transportMode: 'http' | 'cloud-mqtt' | 'hybrid' =
      cleanUrl && resolvedKey ? 'hybrid' : cleanUrl ? 'http' : 'cloud-mqtt';

    setFieldErrors({});
    if (mode === 'add') {
      onAdd({
        name: cleanName,
        transportMode: 'http',
        url: cleanUrl,
        token: cleanToken,
      });
    } else if (coreNode) {
      onConfigure({
        coreId: coreNode.id,
        name: cleanName || undefined,
        transportMode,
        url: cleanUrl || undefined,
        token: cleanToken || undefined,
        coreKey: resolvedKey || undefined,
      });
    }
    setToken('');
    onClose();
  };

  const modeLabel =
    coreNode?.transportMode === 'hybrid'
      ? 'Direct Core + Cloud MQTTS'
      : coreNode?.transportMode === 'cloud-mqtt'
        ? 'Cloud MQTTS'
        : 'Direct Core';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/30 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'add' ? 'Add RuangKitCore' : 'Configure RuangKitCore'}
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        noValidate
        className="bg-white rounded-[24px] sm:rounded-[26px] shadow-[0_24px_64px_rgba(17,24,39,0.22)] w-full max-w-md max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden overscroll-contain"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 pt-5 pb-3.5 shrink-0 border-b border-[#F2F4F8]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-full bg-[#EAF1FF] text-[#4B76F2] flex items-center justify-center shrink-0">
              <Server className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-[#1A1C20] truncate">
                {mode === 'add' ? 'Add Core' : coreNode?.name || 'RuangKitCore'}
              </h2>
              {mode === 'edit' && coreNode ? (
                <p className="text-[11px] text-[#8C92A0] font-mono truncate">
                  {modeLabel} · {coreNode.status}
                  {coreNode.latencyMs ? ` · ${coreNode.latencyMs}ms` : ''}
                  {coreNode.version ? ` · v${coreNode.version}` : ''}
                </p>
              ) : (
                <p className="text-[11px] text-[#8C92A0] truncate">
                  Direct Core device management · Auto MQTTS telemetry
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-full bg-[#F4F6FA] hover:bg-[#EAEFF7] flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-auto min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 space-y-3">
          <div>
            <label htmlFor="core-name" className="block text-xs font-semibold text-[#1A1C20] mb-1">
              Name
            </label>
            <input
              id="core-name"
              type="text"
              aria-invalid={Boolean(fieldErrors.name)}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Villa Core"
              className={`w-full px-3.5 py-2.5 rounded-2xl bg-[#F8F9FC] border text-xs ${
                fieldErrors.name ? 'border-[#D93025]' : 'border-[#E3E7F0]'
              }`}
            />
            {fieldErrors.name && (
              <p role="alert" className="mt-1 text-[11px] text-[#D93025] font-medium">
                {fieldErrors.name}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="core-url" className="block text-xs font-semibold text-[#1A1C20] mb-1">
              Domain URL
            </label>
            <input
              id="core-url"
              type="url"
              aria-invalid={Boolean(fieldErrors.url)}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://core.yourdomain.com"
              className={`w-full px-3.5 py-2.5 rounded-2xl bg-[#F8F9FC] border text-xs font-mono ${
                fieldErrors.url ? 'border-[#D93025]' : 'border-[#E3E7F0]'
              }`}
            />
            {fieldErrors.url && (
              <p role="alert" className="mt-1 text-[11px] text-[#D93025] font-medium">
                {fieldErrors.url}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="core-token" className="block text-xs font-semibold text-[#1A1C20] mb-1">
              Bearer Token
            </label>
            <div className="relative">
              <input
                id="core-token"
                type={showToken ? 'text' : 'password'}
                aria-invalid={Boolean(fieldErrors.token)}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder={
                  mode === 'edit' && coreNode?.tokenSet
                    ? '•••••• (keep existing)'
                    : 'CORE_AUTH_TOKEN'
                }
                className={`w-full pl-3.5 pr-10 py-2.5 rounded-2xl bg-[#F8F9FC] border text-xs font-mono ${
                  fieldErrors.token ? 'border-[#D93025]' : 'border-[#E3E7F0]'
                }`}
              />
              <button
                type="button"
                onClick={() => setShowToken((prev) => !prev)}
                aria-label={showToken ? 'Hide token' : 'Show token'}
                aria-pressed={showToken}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-[#7C828E] hover:text-[#1A1C20] transition-colors"
              >
                {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
            {fieldErrors.token && (
              <p role="alert" className="mt-1 text-[11px] text-[#D93025] font-medium">
                {fieldErrors.token}
              </p>
            )}
          </div>

          {isLegacyMqttOnlyEdit && (
            <div>
              <label htmlFor="core-key" className="block text-xs font-semibold text-[#1A1C20] mb-1">
                Core Key
              </label>
              <input
                id="core-key"
                type="text"
                aria-invalid={Boolean(fieldErrors.coreKey)}
                value={coreKey}
                onChange={(e) => setCoreKey(e.target.value)}
                placeholder="core-xxxx"
                className={`w-full px-3.5 py-2.5 rounded-2xl bg-[#F8F9FC] border text-xs font-mono ${
                  fieldErrors.coreKey ? 'border-[#D93025]' : 'border-[#E3E7F0]'
                }`}
              />
              {fieldErrors.coreKey && (
                <p role="alert" className="mt-1 text-[11px] text-[#D93025] font-medium">
                  {fieldErrors.coreKey}
                </p>
              )}
              {cloudCoreKeys.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {cloudCoreKeys.map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setCoreKey(k)}
                      className="px-2.5 py-1 rounded-full bg-[#E6F8EE] text-[#169C57] text-[10px] font-mono font-semibold"
                    >
                      Online: {k}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {mode === 'edit' && coreNode && (
            <div className="rounded-2xl bg-[#F8F9FC] px-3.5 py-2.5 space-y-1.5 text-[11px] font-mono text-[#5A606D]">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 sm:gap-2">
                <span>Local: {coreNode.mqttStatus.status === 'connected' ? 'on' : 'off'}</span>
                <span className="sm:text-center">Tuya: {coreNode.tuyaStatus.localDevicesOnline}</span>
                <span className="sm:text-right">
                  ZB: {coreNode.zigbeeOnline ? 'on' : 'off'}
                </span>
              </div>
              {coreNode.coreKey && (
                <div className="text-[10px] text-[#169C57] truncate">
                  MQTTS Stream Key: {coreNode.coreKey}
                </div>
              )}
            </div>
          )}

          {mode === 'edit' && coreNode?.error && (
            <p role="alert" className="text-xs text-[#D93025] break-words">
              {coreNode.error}
            </p>
          )}
        </div>

          <div className="px-5 sm:px-6 py-3.5 shrink-0 border-t border-[#F2F4F8] bg-white flex flex-wrap items-center gap-2">
            {mode === 'edit' && coreNode?.status === 'connected' && (
              <button
                type="button"
                onClick={() => onSync(coreNode.id)}
                className="px-3.5 py-2.5 rounded-full bg-[#F4F6FA] hover:bg-[#EAEFF7] text-[#1A1C20] text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Sync
              </button>
            )}
            {mode === 'edit' && coreNode && canRemove && (
              <button
                type="button"
                onClick={() => {
                  onRemove(coreNode.id);
                  onClose();
                }}
                aria-label="Remove Core"
                className="p-2.5 rounded-full bg-[#FFEBE9] hover:bg-[#FAD7D3] text-[#D93025]"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="submit"
              className="flex-1 min-w-[120px] py-2.5 rounded-full bg-[#1A1C20] hover:bg-[#2F333B] text-white text-xs font-semibold transition-colors"
            >
              {mode === 'add' ? 'Add Core' : 'Save Core'}
            </button>
          </div>
      </form>
    </div>
  );
};
