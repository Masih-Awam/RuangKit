import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Pause, Play, Trash2 } from 'lucide-react';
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
  clearConsoleHistory?: () => void;
  runConsole: (command: string) => Promise<void>;
  onNotifyError: (title: string, message?: string) => void;
}

const PRESETS = ['help', 'status', 'db tables', 'logs all all 20', 'tuya scan', 'tuya list', 'z2m list'];
const MAX_CONSOLE_OUTPUT_CHARS = 16_384;

function boundConsoleOutput(output: string): string {
  if (output.length <= MAX_CONSOLE_OUTPUT_CHARS) return output;
  return `${output.slice(0, MAX_CONSOLE_OUTPUT_CHARS)}\n… [output truncated at 16 KB]`;
}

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
  clearConsoleHistory,
  runConsole,
  onNotifyError,
}) => {
  const [pauseScroll, setPauseScroll] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);
  const outputRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!pauseScroll && outputRef.current) {
      outputRef.current.scrollTop = 0;
    }
  }, [consoleHistory.length, pauseScroll]);

  const handleCopyAll = () => {
    const text = consoleHistory.map((item) => `$ ${item.command}\n${item.output}`).join('\n\n');
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedAll(true);
    window.setTimeout(() => setCopiedAll(false), 1500);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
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

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setPauseScroll((v) => !v)}
            aria-pressed={pauseScroll}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-secondary text-[11px] font-semibold text-ink hover:bg-secondary-hover"
          >
            {pauseScroll ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
            {pauseScroll ? 'Resume Scroll' : 'Pause Scroll'}
          </button>
          {consoleHistory.length > 0 && (
            <>
              <button
                type="button"
                onClick={handleCopyAll}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-secondary text-[11px] font-semibold text-ink hover:bg-secondary-hover"
              >
                {copiedAll ? <Check className="w-3 h-3 text-success" /> : <Copy className="w-3 h-3" />}
                {copiedAll ? 'Copied' : 'Copy'}
              </button>
              {clearConsoleHistory && (
                <button
                  type="button"
                  onClick={clearConsoleHistory}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-secondary text-[11px] font-semibold text-ink-muted hover:text-error"
                >
                  <Trash2 className="w-3 h-3" />
                  Clear
                </button>
              )}
            </>
          )}
        </div>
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
      ref={outputRef}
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
              {boundConsoleOutput(item.output)}
            </pre>
          </div>
        ))
      )}
    </div>
  </div>
  );
};
