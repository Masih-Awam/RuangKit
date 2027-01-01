import React, { useEffect, useState } from 'react';
import { ArrowRight, Check, Copy, ExternalLink, X } from 'lucide-react';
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
  const expired = Boolean(devicePairing && secondsLeft === 0);

  return (
    <main className="min-h-dvh bg-canvas flex items-center justify-center py-6 overflow-x-clip">
      <section className="w-[calc(100%-32px)] max-w-[420px] rk-card p-6 sm:p-8 flex flex-col items-center text-center">
        <RuangKitLogo size={52} />

        <h1 className="text-[26px] font-semibold tracking-tight text-ink mt-4">
          RuangKit
        </h1>
        <p className="text-sm text-ink-muted mt-1.5 mb-7">
          Manage your smart home in one place.
        </p>

        {!devicePairing ? (
          <div className="w-full space-y-4">
            {displayError && (
              <div
                role="alert"
                className="p-3 rounded-[14px] bg-error-bg text-error text-xs font-medium flex items-center justify-between gap-2 text-left"
              >
                <span>{displayError}</span>
                <button
                  type="button"
                  onClick={onClearError}
                  aria-label="Dismiss error"
                  className="shrink-0 rounded-full p-0.5 focus-visible:outline-2 focus-visible:outline-error"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={loading}
              onClick={() => void onStartNexusSignIn()}
              className="w-full h-11 sm:h-12 px-5 rounded-full bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold flex items-center justify-center gap-2 transition-colors shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <span>{loading ? 'Connecting to Nexus…' : 'Continue with Nexus'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <div className="w-full space-y-4 text-left">
            <div className="p-4 rounded-[16px] bg-secondary border border-border space-y-2.5">
              <div className="flex items-center justify-between text-xs text-ink-muted">
                <span>Verification code</span>
                <span className="font-mono">
                  {expired ? 'Expired' : `Expires in ${minutes}:${seconds}`}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <code className="text-2xl font-bold tracking-[0.2em] text-ink font-mono select-all">
                  {devicePairing.userCode}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyCode()}
                  className="px-3 py-1.5 rounded-full bg-surface border border-border text-xs font-semibold text-ink hover:bg-canvas inline-flex items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-primary"
                >
                  {copiedCode ? <Check className="w-3.5 h-3.5 text-success" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedCode ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>

            {expired ? (
              <button
                type="button"
                disabled={loading}
                onClick={() => void onStartNexusSignIn()}
                className="w-full h-11 sm:h-12 px-5 rounded-full bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold flex items-center justify-center gap-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <span>Retry with Nexus</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <a
                href={devicePairing.verificationUriComplete || devicePairing.verificationUri}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full h-11 sm:h-12 px-5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold flex items-center justify-center gap-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <span>Open Nexus</span>
                <ExternalLink className="w-4 h-4" />
              </a>
            )}

            <div className="flex items-center justify-between text-xs text-ink-muted pt-1">
              <span>{expired ? 'Code expired.' : 'Waiting for authorization…'}</span>
              <button
                type="button"
                onClick={() => void onCancelNexusSignIn()}
                className="font-semibold text-ink hover:text-error focus-visible:outline-2 focus-visible:outline-primary rounded-sm"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <p className="text-xs text-ink-subtle mt-6">by Masih Awam</p>
      </section>
    </main>
  );
};
