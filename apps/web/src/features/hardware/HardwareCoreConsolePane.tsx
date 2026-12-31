import React from 'react';
import type { CoreConsoleResult } from '@ruangkit/contracts';

interface HardwareCoreConsolePaneProps {
  activeCoreName?: string;
  activeCoreUrlSet: boolean;
  connected: boolean;
  hasActiveCore: boolean;
  consoleCmd: string;
  setConsoleCmd: (value: string) => void;
  consoleError: string;
  setConsoleError: (value: string) => void;
  consoleRunning: boolean;
  consoleHistory: CoreConsoleResult[];
  runConsole: (command: string) => Promise<void>;
  onNotifyError: (title: string, message?: string) => void;
}

const PRESETS = ['help', 'status', 'db tables', 'logs all all 20', 'tuya scan', 'tuya list', 'z2m list'];

export const HardwareCoreConsolePane: React.FC<HardwareCoreConsolePaneProps> = ({
  activeCoreName,
  activeCoreUrlSet,
  connected,
  hasActiveCore,
  consoleCmd,
  setConsoleCmd,
  consoleError,
  setConsoleError,
  consoleRunning,
  consoleHistory,
  runConsole,
  onNotifyError,
}) => (
  <div className="space-y-3">
    <div className="flex flex-wrap gap-1.5">
      {PRESETS.map((preset) => (
        <button
          key={preset}
          type="button"
          disabled={!hasActiveCore || !connected || consoleRunning}
          onClick={async () => {
            setConsoleCmd(preset);
            await runConsole(preset);
          }}
          className="px-2.5 py-1 rounded-full bg-secondary text-[11px] font-mono font-semibold text-ink hover:bg-secondary-hover disabled:opacity-40 transition-colors"
        >
          {preset}
        </button>
      ))}
    </div>

    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!consoleCmd.trim()) {
          setConsoleError('Command required.');
          onNotifyError('Invalid console command', 'Command required.');
          return;
        }
        await runConsole(consoleCmd.trim());
      }}
      className="flex flex-col sm:flex-row gap-2"
      noValidate
    >
      <div className="flex-1 min-w-0">
        <input
          type="text"
          value={consoleCmd}
          onChange={(e) => setConsoleCmd(e.target.value)}
          aria-invalid={Boolean(consoleError)}
          placeholder="help | status | db tables | db read core_logs 20"
          className={`w-full px-3.5 py-2 rounded-xl bg-surface-subtle text-ink placeholder:text-ink-subtle border text-xs font-mono focus:border-focus focus:ring-2 focus:ring-focus ${
            consoleError ? 'border-error' : 'border-border-strong'
          }`}
        />
        {consoleError && (
          <p role="alert" className="mt-1 text-[11px] text-error font-medium">
            {consoleError}
          </p>
        )}
      </div>
      <button
        type="submit"
        disabled={!hasActiveCore || !connected || consoleRunning}
        className="px-4 py-2 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-40 shrink-0 transition-colors"
      >
        {consoleRunning ? '...' : 'Run'}
      </button>
    </form>

    {/* Intentionally dark terminal surface remains fixed in both themes for console legibility. */}
    <div
      aria-busy={consoleRunning}
      className="rounded-2xl bg-[#101813] text-[#E6EFE8] p-4 font-mono text-xs max-h-[380px] overflow-y-auto space-y-3 border border-[#24322A]"
    >
      {consoleHistory.length === 0 ? (
        <div className="text-[#889B8E]">
          {!activeCoreUrlSet
            ? 'Direct HTTP Core URL is required for remote terminal access (commands & telemetry still run via Cloud MQTT).'
            : connected
              ? `Ready${activeCoreName ? ` on ${activeCoreName}` : ''}. Run help, status, db tables, tuya scan, or z2m list.`
              : 'Connect RuangKitCore first.'}
        </div>
      ) : (
        consoleHistory.map((item) => (
          <div
            key={item.traceId}
            className="space-y-1 border-b border-white/10 pb-2.5 last:border-b-0 last:pb-0"
          >
            <div className="flex items-center justify-between gap-2 text-[11px] text-[#889B8E]">
              <span className="text-primary min-w-0 truncate">$ {item.command}</span>
              <span className="shrink-0">{item.traceId}</span>
            </div>
            <pre className="whitespace-pre-wrap break-words text-[11px] leading-relaxed">
              {item.output}
            </pre>
          </div>
        ))
      )}
    </div>
  </div>
);
