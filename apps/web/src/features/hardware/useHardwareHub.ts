import React, { useEffect, useRef, useState } from 'react';
import type { CoreDbInspection, CoreConsoleResult, CoreLogModule } from '@ruangkit/contracts';
import type { HardwareHubViewProps, HubSubTab } from './types.ts';

export const MAX_CONSOLE_OUTPUT_CHARS = 16_384;
const CONSOLE_TRUNCATION_SUFFIX = '\n… [output truncated at 16 KB]';

export function boundConsoleOutput(output: string): string {
  if (output.length <= MAX_CONSOLE_OUTPUT_CHARS || output.endsWith(CONSOLE_TRUNCATION_SUFFIX)) {
    return output;
  }
  return `${output.slice(0, MAX_CONSOLE_OUTPUT_CHARS)}${CONSOLE_TRUNCATION_SUFFIX}`;
}

export function useHardwareHub({
  state,
  onInspectCoreDb,
  onRunCoreConsole,
  onPublishMqtt,
  onNotifyError,
}: Pick<
  HardwareHubViewProps,
  'state' | 'onInspectCoreDb' | 'onRunCoreConsole' | 'onPublishMqtt' | 'onNotifyError'
>) {
  const [subTab, setSubTab] = useState<HubSubTab>('stream');
  const [corePane, setCorePane] = useState<'logs' | 'console' | 'db'>('logs');
  const [coreModuleFilter, setCoreModuleFilter] = useState<'all' | CoreLogModule>('all');
  const [consoleCmd, setConsoleCmd] = useState('status');
  const [consoleError, setConsoleError] = useState('');
  const [consoleRunning, setConsoleRunning] = useState(false);
  const [consoleHistory, setConsoleHistory] = useState<CoreConsoleResult[]>([]);
  const [dbTable, setDbTable] = useState('core_logs');
  const [dbLoading, setDbLoading] = useState(false);
  const [dbSnapshot, setDbSnapshot] = useState<CoreDbInspection | null>(null);
  const [selectedMcuId, setSelectedMcuId] = useState<string>(
    state.microcontrollers[0]?.id ?? ''
  );
  const [pubTopic, setPubTopic] = useState('');
  const [pubPayload, setPubPayload] = useState('');
  const [pubErrors, setPubErrors] = useState<Record<string, string>>({});
  const [selectedMapEntity, setSelectedMapEntity] = useState<string | null>(null);
  const dbRequestSequence = useRef(0);
  const consoleRequestSequence = useRef(0);
  const dbAbortControllerRef = useRef<AbortController | null>(null);
  const consoleAbortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    dbAbortControllerRef.current?.abort();
    consoleAbortControllerRef.current?.abort();
    dbRequestSequence.current += 1;
    consoleRequestSequence.current += 1;
    setDbSnapshot(null);
    setConsoleHistory([]);
    setDbLoading(false);
    setConsoleRunning(false);
    return () => {
      dbRequestSequence.current += 1;
      consoleRequestSequence.current += 1;
      dbAbortControllerRef.current?.abort();
      consoleAbortControllerRef.current?.abort();
      dbAbortControllerRef.current = null;
      consoleAbortControllerRef.current = null;
    };
  }, [state.activeCoreId]);

  const activeCore =
    state.cores.find((c) => c.id === state.activeCoreId) ?? state.cores[0];

  const scopedMcus = state.microcontrollers.filter(
    (m) => !m.coreId || m.coreId === state.activeCoreId
  );
  const selectedMcu = scopedMcus.find((m) => m.id === selectedMcuId) ?? scopedMcus[0];

  const runConsole = async (command: string) => {
    const coreId = state.activeCoreId;
    if (!coreId || state.coreStatus.status !== 'connected' || consoleRunning) return;
    consoleAbortControllerRef.current?.abort();
    const controller = new AbortController();
    consoleAbortControllerRef.current = controller;
    const sequence = ++consoleRequestSequence.current;
    setConsoleRunning(true);
    setConsoleError('');
    try {
      const result = await onRunCoreConsole(coreId, command, controller.signal);
      if (!controller.signal.aborted && sequence === consoleRequestSequence.current && coreId === state.activeCoreId && result) {
        const boundedResult = { ...result, output: boundConsoleOutput(result.output) };
        setConsoleHistory((prev) => [boundedResult, ...prev].slice(0, 12));
      }
    } catch {
      if (!controller.signal.aborted && sequence === consoleRequestSequence.current) setConsoleError('Core console request failed.');
    } finally {
      if (sequence === consoleRequestSequence.current) setConsoleRunning(false);
      if (consoleAbortControllerRef.current === controller) consoleAbortControllerRef.current = null;
    }
  };

  const inspectDb = async (table: string) => {
    const coreId = state.activeCoreId;
    if (!coreId || state.coreStatus.status !== 'connected' || dbLoading) return;
    dbAbortControllerRef.current?.abort();
    const controller = new AbortController();
    dbAbortControllerRef.current = controller;
    const sequence = ++dbRequestSequence.current;
    setDbLoading(true);
    try {
      const result = await onInspectCoreDb(coreId, table, 25, controller.signal);
      if (!controller.signal.aborted && sequence === dbRequestSequence.current && coreId === state.activeCoreId && result) setDbSnapshot(result);
    } catch {
      if (!controller.signal.aborted && sequence === dbRequestSequence.current) onNotifyError('Core database request failed');
    } finally {
      if (sequence === dbRequestSequence.current) setDbLoading(false);
      if (dbAbortControllerRef.current === controller) dbAbortControllerRef.current = null;
    }
  };

  const scopedPackets = state.mqttEvents.filter(
    (pkt) => !pkt.coreId || pkt.coreId === state.activeCoreId
  );
  const scopedLogs = state.coreLogs.filter(
    (l) =>
      (!l.coreId || l.coreId === state.activeCoreId) &&
      (coreModuleFilter === 'all' || l.module === coreModuleFilter)
  );

  const handlePublish = (e: React.FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!pubTopic.trim()) {
      errs.topic = 'Topic required.';
    }
    let parsedObj: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(pubPayload);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        errs.payload = 'JSON object required.';
      } else {
        parsedObj = parsed as Record<string, unknown>;
      }
    } catch {
      errs.payload = 'Valid JSON required.';
    }

    if (Object.keys(errs).length > 0 || !parsedObj) {
      const msg = Object.values(errs)[0];
      setPubErrors(errs);
      onNotifyError('Invalid MQTT form', msg);
      return;
    }

    setPubErrors({});
    onPublishMqtt(pubTopic.trim(), parsedObj, state.activeCoreId);
  };

  return {
    subTab,
    setSubTab,
    corePane,
    setCorePane,
    coreModuleFilter,
    setCoreModuleFilter,
    consoleCmd,
    setConsoleCmd,
    consoleError,
    setConsoleError,
    consoleRunning,
    consoleHistory,
    clearConsoleHistory: () => setConsoleHistory([]),
    dbTable,
    setDbTable,
    dbLoading,
    dbSnapshot,
    setSelectedMcuId,
    pubTopic,
    setPubTopic,
    pubPayload,
    setPubPayload,
    pubErrors,
    selectedMapEntity,
    setSelectedMapEntity,
    scopedMcus,
    selectedMcu,
    runConsole,
    inspectDb,
    scopedPackets,
    scopedLogs,
    handlePublish,
    activeCore,
  };
}
