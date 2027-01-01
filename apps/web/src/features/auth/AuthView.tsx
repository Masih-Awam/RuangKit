import React, { useEffect, useState } from 'react';
import { ArrowRight, Check, Copy, ExternalLink, ShieldCheck, X } from 'lucide-react';
import type { ProblemDetail } from '@ruangkit/contracts';
import type { NexusDeviceStartResponse } from '../../shared/infrastructure/authClient.ts';
import { RuangKitLogo } from '../../shared/ui/Primitives.tsx';

interface AuthViewProps {
  loading: boolean;
  problem: ProblemDetail | null;
  devicePairing: NexusDeviceStartResponse | null;
  onStartNexusSignIn: () => Promise<void>;
  onCancelNexusSignIn: () => Promise<void>;
  onClearError: () => void;
}

export const AuthView: React.FC<AuthViewProps> = ({
  loading,
  problem,
  devicePairing,
  onStartNexusSignIn,
  onCancelNexusSignIn,
  onClearError,
}) => {
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);

  useEffect(() => {
    if (!devicePairing) {
      setSecondsLeft(0);
      return;
    }
    const update = () => {
      const diff = Math.max(0, Math.floor((new Date(devicePairing.expiresAt).getTime() - Date.now()) / 1000));
      setSecondsLeft(diff);
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [devicePairing]);

  const handleCopyCode = async () => {
    if (!devicePairing) return;
    try {
      await navigator.clipboard.writeText(devicePairing.userCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  const displayError = problem
    ? problem.status >= 500
      ? 'Internal service error.'
      : problem.detail
    : '';

  const minutes = Math.floor(secondsLeft / 60);
  const seconds = String(secondsLeft % 60).padStart(2, '0');

  return (
    <div className="min-h-dvh bg-canvas flex items-center justify-center p-3 sm:p-6 overflow-x-clip">
      <div className="w-full max-w-[920px] grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-stretch my-auto">
        <section className="lg:col-span-6 rounded-[24px] sm:rounded-[28px] min-h-[164px] sm:min-h-[240px] lg:min-h-[460px] bg-gradient-to-br from-[#65A30D] via-[#4C8724] to-[#2F5B16] text-white shadow-[0_16px_42px_rgba(32,68,24,0.22)] flex flex-col justify-between relative overflow-hidden p-5 sm:p-8">
          {!heroImgFailed && (
            <img
              src="/src/assets/images/auth_smart_home_1797130434545.jpg"
              alt="RuangKit smart home interior"
              width={896}
              height={1200}
              loading="eager"
              fetchPriority="high"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setHeroImgFailed(true)}
              className="absolute inset-0 w-full h-full object-cover select-none"
            />
          )}
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-b from-black/20 via-transparent to-black/60 pointer-events-none"
          />
          <div className="relative z-10">
            <div className="inline-flex items-center gap-2 bg-surface/90 backdrop-blur-md text-ink px-3.5 py-2 rounded-full shadow-sm">
              <RuangKitLogo size={20} />
              <span className="text-sm font-bold tracking-tight">RuangKit</span>
            </div>
          </div>
          <div className="relative z-10 mt-auto pt-10 sm:pt-16 lg:pt-20">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight leading-tight drop-shadow-xs">
              Smart Home
            </h1>
            <p className="text-xs sm:text-sm text-white/90 mt-1">
              Live control &amp; energy.
            </p>
          </div>
        </section>

        <section className="lg:col-span-6 rk-card p-5 sm:p-8 flex flex-col justify-center">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-secondary text-ink-muted text-xs font-semibold w-fit mb-5">
            <ShieldCheck className="w-3.5 h-3.5 text-primary" />
            Masih Awam Nexus SSO
          </div>

          <h2 className="text-xl font-bold text-ink mb-2">
            Sign in to RuangKit
          </h2>
          <p className="text-xs text-ink-muted mb-6 leading-relaxed">
            Authenticate with your Masih Awam Nexus account to access your isolated smart-home workspace and shared spaces.
          </p>

          {!devicePairing ? (
            <div className="space-y-4">
              {displayError && (
                <div role="alert" className="p-3 rounded-[14px] bg-error-bg text-error text-xs font-medium flex items-center justify-between gap-2">
                  <span>{displayError}</span>
                  <button type="button" onClick={onClearError} aria-label="Dismiss error" className="shrink-0">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <button
                type="button"
                disabled={loading}
                onClick={() => void onStartNexusSignIn()}
                className="w-full py-3.5 px-5 rounded-full bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold flex items-center justify-center gap-2 transition-colors shadow-xs"
              >
                <span>{loading ? 'Starting Nexus sign-in…' : 'Sign in with Masih Awam Nexus'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="p-4 rounded-[16px] bg-secondary border border-border space-y-3">
                <div className="flex items-center justify-between text-xs text-ink-muted">
                  <span>Verification code</span>
                  <span className="font-mono">Expires in {minutes}:{seconds}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <code className="text-2xl font-bold tracking-[0.2em] text-ink font-mono select-all">
                    {devicePairing.userCode}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyCode()}
                    className="px-3 py-1.5 rounded-full bg-surface border border-border text-xs font-semibold text-ink hover:bg-canvas inline-flex items-center gap-1.5"
                  >
                    {copiedCode ? <Check className="w-3.5 h-3.5 text-success" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedCode ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>

              <a
                href={devicePairing.verificationUriComplete || devicePairing.verificationUri}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-3 px-5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <span>Open Masih Awam Nexus</span>
                <ExternalLink className="w-4 h-4" />
              </a>

              <div className="flex items-center justify-between text-xs text-ink-muted pt-1">
                <span>Waiting for authorization…</span>
                <button
                  type="button"
                  onClick={() => void onCancelNexusSignIn()}
                  className="font-semibold text-ink hover:text-error"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
