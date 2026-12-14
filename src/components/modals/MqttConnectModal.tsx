import React, { useEffect, useState } from 'react';
import { Cloud, Eye, EyeOff, Lock, Server, User, X } from 'lucide-react';
import type { CloudMqttBrokerState } from '../../types/iot';

interface MqttConnectModalProps {
  open: boolean;
  cloudMqtt?: CloudMqttBrokerState;
  onClose: () => void;
  onConfigureCloud: (payload: {
    brokerUrl: string;
    username?: string;
    password?: string;
    clientGroup?: string;
    useSharedSub?: boolean;
  }) => void;
  onNotifyError: (title: string, message?: string) => void;
}

export const MqttConnectModal: React.FC<MqttConnectModalProps> = ({
  open,
  cloudMqtt,
  onClose,
  onConfigureCloud,
  onNotifyError,
}) => {
  const [cloudUrl, setCloudUrl] = useState('');
  const [cloudUser, setCloudUser] = useState('');
  const [cloudPass, setCloudPass] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [clientGroup, setClientGroup] = useState('ruangkit-cloud');
  const [useSharedSub, setUseSharedSub] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setCloudUrl(cloudMqtt?.brokerUrl || '');
    setClientGroup(cloudMqtt?.clientGroup || 'ruangkit-cloud');
    setUseSharedSub(cloudMqtt?.useSharedSub ?? true);
    setError('');
    setCloudPass('');
    setShowPass(false);
  }, [open, cloudMqtt?.brokerUrl, cloudMqtt?.clientGroup, cloudMqtt?.useSharedSub]);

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
    const clean = cloudUrl.trim();
    if (!clean) {
      setError('Cloud Broker URL required.');
      onNotifyError('Invalid Broker', 'Cloud Broker URL required.');
      return;
    }
    if (!/^(mqtts?|wss?):\/\//i.test(clean)) {
      const msg = 'Use mqtts://, mqtt://, wss://, or ws:// URL.';
      setError(msg);
      onNotifyError('Invalid Broker', msg);
      return;
    }
    setError('');
    onConfigureCloud({
      brokerUrl: clean,
      username: cloudUser.trim() || undefined,
      password: cloudPass || undefined,
      clientGroup: clientGroup.trim() || 'ruangkit-cloud',
      useSharedSub,
    });
    setCloudPass('');
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/30 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Connect Cloud MQTT Broker"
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
              <Cloud className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-[#1A1C20] truncate">Cloud Broker</h2>
              <p className="text-[11px] text-[#8C92A0] font-mono truncate">
                {cloudMqtt?.status || 'unconfigured'} · RuangKit Cloud ↔ Core
              </p>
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
              <label htmlFor="mqtt-url" className="block text-xs font-semibold text-[#1A1C20] mb-1">
                Cloud Broker URL
              </label>
              <div className="relative">
                <Server className="w-4 h-4 text-[#8C92A0] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="mqtt-url"
                  type="text"
                  aria-invalid={Boolean(error)}
                  value={cloudUrl}
                  onChange={(e) => setCloudUrl(e.target.value)}
                  placeholder="mqtts://broker.yourdomain.com:8883"
                  className={`w-full pl-10 pr-3 py-2.5 rounded-2xl bg-[#F8F9FC] border text-xs font-mono text-[#1A1C20] ${
                    error ? 'border-[#D93025]' : 'border-[#E3E7F0]'
                  }`}
                />
              </div>
              {error && (
                <p role="alert" className="mt-1 text-[11px] text-[#D93025] font-medium">
                  {error}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="mqtt-user" className="block text-xs font-semibold text-[#1A1C20] mb-1">
                  Username
                </label>
                <div className="relative">
                  <User className="w-3.5 h-3.5 text-[#8C92A0] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="mqtt-user"
                    type="text"
                    value={cloudUser}
                    onChange={(e) => setCloudUser(e.target.value)}
                    placeholder="username"
                    className="w-full pl-9 pr-3 py-2.5 rounded-2xl bg-[#F8F9FC] border border-[#E3E7F0] text-xs text-[#1A1C20]"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="mqtt-pass" className="block text-xs font-semibold text-[#1A1C20] mb-1">
                  Password
                </label>
                <div className="relative">
                  <Lock className="w-3.5 h-3.5 text-[#8C92A0] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="mqtt-pass"
                    type={showPass ? 'text' : 'password'}
                    value={cloudPass}
                    onChange={(e) => setCloudPass(e.target.value)}
                    placeholder="••••••"
                    className="w-full pl-9 pr-9 py-2.5 rounded-2xl bg-[#F8F9FC] border border-[#E3E7F0] text-xs text-[#1A1C20]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((prev) => !prev)}
                    aria-label={showPass ? 'Hide password' : 'Show password'}
                    aria-pressed={showPass}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-[#7C828E] hover:text-[#1A1C20] transition-colors"
                  >
                    {showPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="rounded-2xl bg-[#F8F9FC] p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="cloud-group" className="text-[11px] font-semibold text-[#5A606D]">
                  $share Group
                </label>
                <input
                  id="cloud-group"
                  type="text"
                  value={clientGroup}
                  onChange={(e) => setClientGroup(e.target.value)}
                  className="w-full sm:w-36 px-2.5 py-1 rounded-xl bg-white border border-[#E3E7F0] text-[11px] font-mono text-[#1A1C20]"
                />
              </div>
              <label className="flex items-center justify-between gap-2 text-[11px] text-[#5A606D] cursor-pointer">
                <span>MQTT 5.0 Shared Subscription</span>
                <input
                  type="checkbox"
                  checked={useSharedSub}
                  onChange={(e) => setUseSharedSub(e.target.checked)}
                  className="accent-[#1A1C20] shrink-0"
                />
              </label>
              {cloudMqtt && cloudMqtt.connectedCoreKeys.length > 0 && (
                <div className="text-[10px] font-mono text-[#169C57] break-words">
                  Online Cores: {cloudMqtt.connectedCoreKeys.join(', ')}
                </div>
              )}
            </div>

            {!error && cloudMqtt?.error && (
              <p role="alert" className="text-xs text-[#D93025] break-words">
                {cloudMqtt.error}
              </p>
            )}
          </div>

          <div className="px-5 sm:px-6 py-3.5 shrink-0 border-t border-[#F2F4F8] bg-white">
            <button
              type="submit"
              className="w-full py-2.5 rounded-full bg-[#1A1C20] hover:bg-[#2F333B] text-white text-xs font-semibold transition-colors"
            >
              Save Cloud Broker
            </button>
          </div>
      </form>
    </div>
  );
};
