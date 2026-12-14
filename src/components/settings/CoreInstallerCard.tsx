import React, { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Download, RefreshCw, Terminal } from 'lucide-react';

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
  commands: {
    unix: string;
    windows: string;
  };
  packages: InstallerPackage[];
}

function detectInitialOS(): TargetOS {
  if (typeof navigator === 'undefined') return 'windows';
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('win')) return 'windows';
  if (ua.includes('mac')) return 'darwin';
  return 'linux';
}

function formatSizeMb(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const CoreInstallerCard: React.FC = () => {
  const [selectedOS, setSelectedOS] = useState<TargetOS>(detectInitialOS);
  const [manifest, setManifest] = useState<CoreInstallerManifest | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const loadManifest = async () => {
    setLoading(true);
    setError('');
    try {
      const resp = await fetch('/api/installer/core/manifest', {
        headers: { Accept: 'application/json' },
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as CoreInstallerManifest;
      setManifest(data);
    } catch {
      setError('Unable to load installer right now.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadManifest();
  }, []);

  const osPackages = useMemo(
    () => (manifest?.packages || []).filter((p) => p.os === selectedOS && p.available),
    [manifest, selectedOS]
  );

  const cliCommand = useMemo(() => {
    if (!manifest) return '';
    return selectedOS === 'windows' ? manifest.commands.windows : manifest.commands.unix;
  }, [manifest, selectedOS]);

  const handleCopy = async () => {
    if (!cliCommand) return;
    try {
      await navigator.clipboard.writeText(cliCommand);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked; ignore
    }
  };

  return (
    <section className="rk-card p-5 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-full bg-[#EAF1FF] text-[#4B76F2] flex items-center justify-center shrink-0">
            <Terminal className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-[#1A1C20] truncate">
              Core Installer
            </h2>
            <p className="text-xs text-[#8C92A0] truncate">
              {manifest ? `v${manifest.version}` : 'v1.3.0'} · Click to install · Opens TUI
            </p>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Target operating system"
          className="inline-flex items-center rounded-full bg-[#F4F6FA] p-1 gap-0.5 max-w-full overflow-x-auto no-scrollbar"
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
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelectedOS(tab.id)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 transition-all ${
                  active
                    ? 'bg-white text-[#1A1C20] shadow-xs'
                    : 'text-[#7C828E] hover:text-[#1A1C20]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-[#FFEBE9] px-3.5 py-2.5 text-xs text-[#D93025]">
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
          <div className="h-9 w-52 rounded-full bg-[#F4F6FA] animate-pulse" />
        ) : (
          osPackages.map((pkg) => (
            <a
              key={pkg.id}
              href={pkg.url}
              download={pkg.filename}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                pkg.primary
                  ? 'bg-[#4B76F2] hover:bg-[#3B66E0] text-white'
                  : 'bg-[#F4F6FA] hover:bg-[#E9EEF7] text-[#1A1C20]'
              }`}
            >
              <Download className={`w-3.5 h-3.5 ${pkg.primary ? 'text-white' : 'text-[#5A606D]'}`} />
              <span>{pkg.label}</span>
              {pkg.sizeBytes ? (
                <span className={pkg.primary ? 'text-white/75' : 'text-[#8C92A0]'}>
                  {formatSizeMb(pkg.sizeBytes)}
                </span>
              ) : null}
            </a>
          ))
        )}
      </div>

      {cliCommand && (
        <div className="flex items-center gap-2 rounded-2xl bg-[#F8F9FC] border border-[#E6EAF2] px-3.5 py-2">
          <span className="text-[11px] font-medium text-[#8C92A0] shrink-0 hidden sm:inline">
            CLI
          </span>
          <div className="flex-1 min-w-0 overflow-x-auto no-scrollbar">
            <code className="block font-mono text-xs text-[#1A1C20] whitespace-nowrap select-all">
              {cliCommand}
            </code>
          </div>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white border border-[#E2E6EF] hover:bg-[#F2F5FA] text-[#1A1C20] text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-[#169C57]" /> Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-[#5A606D]" /> Copy
              </>
            )}
          </button>
        </div>
      )}

      <div className="pt-3 border-t border-[#F2F4F8] grid grid-cols-1 sm:grid-cols-3 gap-2 sm:gap-4 text-xs">
        <div className="min-w-0 truncate">
          <span className="font-semibold text-[#1A1C20]">No Docker</span>
          <span className="text-[#8C92A0]"> · Direct LAN &amp; USB</span>
        </div>
        <div className="min-w-0 truncate">
          <span className="font-semibold text-[#1A1C20]">TUI Tab 6</span>
          <span className="text-[#8C92A0]"> · Z2M, Mosquitto, Service</span>
        </div>
        <div className="min-w-0 truncate">
          <span className="font-semibold text-[#1A1C20]">Update</span>
          <span className="text-[#8C92A0]"> · </span>
          <span className="font-mono text-[#5A606D]">ruangkit-core update</span>
        </div>
      </div>
    </section>
  );
};
