import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, Download, RefreshCw, Terminal } from 'lucide-react';
import { getSafeDownloadUrl } from '../../shared/utils/secureUrls.ts';
import { Skeleton } from '../../shared/ui/Skeleton.tsx';

type TargetOS = 'windows' | 'darwin' | 'linux';

interface InstallerPackage {
  id: string;
  os: TargetOS;
  arch: 'amd64' | 'arm64';
  label: string;
  format: 'exe' | 'app' | 'deb' | 'setup';
  filename: string;
  available: boolean;
  primary: boolean;
  url: string;
  sizeBytes?: number;
}

interface CoreInstallerManifest {
  version: string;
  releasedAt: string;
  cloudBaseUrl: string;
  cloudMqttUrl: string;
  prebuiltAvailableCount: number;
  scripts: {
    unix: string;
    windows: string;
  };
  commands: {
    unix: string;
    windows: string;
  };
  bundleTarGzUrl: string;
  bundleZipUrl: string;
  packages: InstallerPackage[];
}

function detectInitialOS(): TargetOS {
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('win')) return 'windows';
  if (ua.includes('mac')) return 'darwin';
  return 'linux';
}

function formatSizeMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const CoreInstallerCard: React.FC<{ defaultExpanded?: boolean }> = ({ defaultExpanded = true }) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [selectedOS, setSelectedOS] = useState<TargetOS>(detectInitialOS);
  const [manifest, setManifest] = useState<CoreInstallerManifest | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const manifestControllerRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(false);

  const loadManifest = async () => {
    manifestControllerRef.current?.abort();
    const controller = new AbortController();
    manifestControllerRef.current = controller;
    const { signal } = controller;
    setLoading(true);
    setError('');
    try {
      const resp = await fetch('/api/installer/core/manifest', {
        headers: { Accept: 'application/json' },
        signal,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as CoreInstallerManifest;
      if (!signal.aborted) setManifest(data);
    } catch {
      if (!signal.aborted) setError('Unable to load installer right now.');
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    void loadManifest();
    return () => {
      mountedRef.current = false;
      manifestControllerRef.current?.abort();
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const osPackages = useMemo(
    () => (manifest?.packages || []).filter(
      (p) => p.os === selectedOS && p.available && getSafeDownloadUrl(p.url) !== null
    ),
    [manifest, selectedOS]
  );

  const bundleUrl = manifest
    ? getSafeDownloadUrl(selectedOS === 'windows' ? manifest.bundleZipUrl : manifest.bundleTarGzUrl)
    : null;
  const scriptUrl = manifest
    ? getSafeDownloadUrl(
        selectedOS === 'windows' ? manifest.scripts.windows : manifest.scripts.unix,
        true
      )
    : null;

  const cliCommand = useMemo(() => {
    if (!manifest) return '';
    return selectedOS === 'windows' ? manifest.commands.windows : manifest.commands.unix;
  }, [manifest, selectedOS]);

  const isCliBlockedByPreview = useMemo(() => {
    if (!cliCommand) return false;
    return cliCommand.includes('ais-dev-') || cliCommand.includes('ais-pre-');
  }, [cliCommand]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(cliCommand);
      if (!mountedRef.current) return;
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    } catch {
      // Clipboard blocked; ignore
    }
  };

  return (
    <section className="rk-card p-5 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex items-center gap-3 min-w-0 text-left group"
        >
          <div className="w-9 h-9 rounded-full bg-success-bg text-success flex items-center justify-center shrink-0">
            <Terminal className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h2 className="text-base font-semibold text-ink truncate">
                Core Installer
              </h2>
              {expanded ? (
                <ChevronDown className="w-4 h-4 text-ink-muted shrink-0" />
              ) : (
                <ChevronRight className="w-4 h-4 text-ink-muted shrink-0" />
              )}
            </div>
            <p className="text-xs text-ink-muted truncate">
              {manifest ? `v${manifest.version}` : 'Loading version…'} · Auto-generates Auth Token · Opens TUI
            </p>
          </div>
        </button>

        {expanded && (
          <div
            role="tablist"
            aria-label="Target operating system"
            onKeyDown={(e) => {
              const order = ['windows', 'darwin', 'linux'] as const;
              const idx = order.indexOf(selectedOS);
              let nextIdx = -1;
              if (e.key === 'ArrowRight') nextIdx = (idx + 1) % order.length;
              else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + order.length) % order.length;
              else if (e.key === 'Home') nextIdx = 0;
              else if (e.key === 'End') nextIdx = order.length - 1;
              if (nextIdx >= 0) {
                e.preventDefault();
                setSelectedOS(order[nextIdx]);
              }
            }}
            className="inline-flex items-center rounded-full bg-secondary p-1 gap-0.5 max-w-full overflow-x-auto no-scrollbar"
          >
            {(
              [
                { id: 'windows', label: 'Windows' },
                { id: 'darwin', label: 'macOS' },
                { id: 'linux', label: 'Linux' },
              ] as const
            ).map((tab) => {
              const active = selectedOS === tab.id;
              return (
                <button
                  key={tab.id}
                  id={`installer-os-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls="installer-os-panel"
                  tabIndex={active ? 0 : -1}
                  onClick={() => setSelectedOS(tab.id)}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 transition-all ${
                    active
                      ? 'bg-selected text-ink ring-1 ring-selected-border'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {expanded && (
        <>

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-error-bg px-3.5 py-2.5 text-xs text-error">
          <span className="truncate">{error}</span>
          <button
            type="button"
            onClick={() => void loadManifest()}
            className="inline-flex items-center gap-1 font-semibold whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Retry
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {loading ? (
          <div role="status" aria-busy="true" aria-label="Loading installer options">
            <Skeleton className="h-9 w-52 rounded-full" />
          </div>
        ) : osPackages.length > 0 ? (
          osPackages.map((pkg) => (
            <a
              key={pkg.id}
              href={getSafeDownloadUrl(pkg.url) ?? undefined}
              download={pkg.filename}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                pkg.primary
                  ? 'bg-primary hover:bg-primary-hover text-on-primary'
                  : 'bg-secondary hover:bg-secondary-hover text-ink'
              }`}
            >
              <Download className={`w-3.5 h-3.5 ${pkg.primary ? 'text-on-primary' : 'text-ink-muted'}`} />
              <span>{pkg.label}</span>
              {pkg.sizeBytes ? (
                <span className={pkg.primary ? 'text-on-primary/75' : 'text-ink-muted'}>
                  {formatSizeMb(pkg.sizeBytes)}
                </span>
              ) : null}
            </a>
          ))
        ) : manifest ? (
          <>
            {bundleUrl && (
              <a
                href={bundleUrl}
                download={`ruangkit-core-v${manifest.version}.${selectedOS === 'windows' ? 'zip' : 'tar.gz'}`}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 transition-colors bg-primary hover:bg-primary-hover text-on-primary"
              >
                <Download className="w-3.5 h-3.5 text-on-primary" />
                <span>Source Bundle ({selectedOS === 'windows' ? '.zip' : '.tar.gz'})</span>
              </a>
            )}
            {scriptUrl && (
              <a
                href={scriptUrl}
                download={selectedOS === 'windows' ? 'install-ruangkit-core.ps1' : 'install-ruangkit-core.sh'}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 transition-colors bg-secondary hover:bg-secondary-hover text-ink"
              >
                <Download className="w-3.5 h-3.5 text-ink-muted" />
                <span>{selectedOS === 'windows' ? 'install.ps1' : 'install.sh'}</span>
              </a>
            )}
          </>
        ) : null}
      </div>

      {cliCommand && !isCliBlockedByPreview ? (
        <div className="flex items-center gap-2 rounded-2xl bg-surface-subtle border border-border-strong px-3.5 py-2">
          <span className="text-[11px] font-medium text-ink-muted shrink-0 hidden sm:inline">
            CLI
          </span>
          <div className="flex-1 min-w-0 overflow-x-auto no-scrollbar">
            <code className="block font-mono text-xs text-ink whitespace-nowrap select-all">
              {cliCommand}
            </code>
          </div>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-surface border border-border-strong hover:bg-secondary-hover text-ink text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-accent" /> Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-ink-muted" /> Copy
              </>
            )}
          </button>
        </div>
      ) : isCliBlockedByPreview ? (
        <div className="rounded-2xl bg-surface-subtle border border-border-strong px-3.5 py-2.5 space-y-1.5">
          <p className="text-[11px] text-ink-muted leading-relaxed">
            Download the Source Bundle above, extract it, and run:{' '}
            <code className="font-mono text-ink select-all">
              {selectedOS === 'windows'
                ? 'cargo build --release --bin ruangkit-core; .\\target\\release\\ruangkit-core.exe tui'
                : 'cargo build --release --bin ruangkit-core; ./target/release/ruangkit-core tui'}
            </code>
          </p>
        </div>
      ) : null}

      <div className="pt-3 border-t border-border grid grid-cols-1 sm:grid-cols-3 gap-2 sm:gap-4 text-xs">
        <div className="min-w-0 truncate">
          <span className="font-semibold text-ink">Auto Token</span>
          <span className="text-ink-muted"> · Random on install</span>
        </div>
        <div className="min-w-0 truncate">
          <span className="font-semibold text-ink">TUI Tab 6</span>
          <span className="text-ink-muted"> · Z2M, Mosquitto, Service</span>
        </div>
        <div className="min-w-0 truncate">
          <span className="font-semibold text-ink">Reveal Token</span>
          <span className="text-ink-muted"> · </span>
          <span className="font-mono text-ink-muted">env get --reveal</span>
        </div>
      </div>
        </>
      )}
    </section>
  );
};
