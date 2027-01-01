import React, { useEffect, useRef, useState } from 'react';
import type { CoreDbInspection, CoreConsoleResult, CoreLogModule } from '@ruangkit/contracts';
import type { HardwareHubViewProps, HubAdvancedPane, HubSubTab } from './types.ts';

export const MAX_CONSOLE_OUTPUT_BYTES = 16_384;
const CONSOLE_TRUNCATION_SUFFIX = '\n… [output truncated at 16 KB]';
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8');

export function boundConsoleOutput(output: string): string {
  const bytes = utf8Encoder.encode(output);
  if (bytes.byteLength <= MAX_CONSOLE_OUTPUT_BYTES) {
    return output;
  }
  const suffixBytes = utf8Encoder.encode(CONSOLE_TRUNCATION_SUFFIX);
  let end = Math.max(0, MAX_CONSOLE_OUTPUT_BYTES - suffixBytes.byteLength);
  // Avoid splitting a multi-byte UTF-8 sequence at the cut boundary.
  while (end > 0 && (bytes[end] & 0b1100_0000) === 0b1000_0000) {
    end -= 1;
  }
  return `${utf8Decoder.decode(bytes.subarray(0, end))}${CONSOLE_TRUNCATION_SUFFIX}`;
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
  const [subTab, setSubTab] = useState<HubSubTab>('overview');
  const [corePane, setCorePane] = useState<HubAdvancedPane>('stream');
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
