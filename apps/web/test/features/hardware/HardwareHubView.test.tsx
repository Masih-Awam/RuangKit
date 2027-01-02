// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { HardwareHubView } from '../../../src/features/hardware/HardwareHubView.tsx';
import { createMockAppState, createMockCoreNode } from '../../fixtures/mockAppState.ts';
import type { CoreDbInspection } from '@ruangkit/contracts';

describe('src/components/views/HardwareHubView', () => {
  it('discards an in-flight DB response after switching active Core', async () => {
    let resolveDb!: (value: CoreDbInspection) => void;
    const pending = new Promise<CoreDbInspection>((resolve) => { resolveDb = resolve; });
    const inspect = vi.fn((_coreId: string, _table?: string, _limit?: number, _signal?: AbortSignal) => pending);
    const core1 = createMockCoreNode({ id: 'core-1', status: 'connected' });
    const core2 = createMockCoreNode({ id: 'core-2', status: 'connected' });
    const base = createMockAppState({ activeCoreId: 'core-1', cores: [core1, core2], coreStatus: { ...createMockAppState().coreStatus, status: 'connected' } });
    const props = (state: ReturnType<typeof createMockAppState>) => ({
      state,
      onUpdateVirtualPin: vi.fn(), onPublishMqtt: vi.fn(),
      onAddCore: vi.fn(), onConfigureCore: vi.fn(), onSyncCore: vi.fn(), onClearCoreLogs: vi.fn(),
      onInspectCoreDb: inspect, onRunCoreConsole: vi.fn(), onStartPermitJoin: vi.fn(),
      onNotifyError: vi.fn(),
    });
    const { rerender } = render(<HardwareHubView {...props(base)} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Core Logs' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Database' }));
    const oldSignal = inspect.mock.calls[0]?.[3];
    expect(oldSignal).toBeInstanceOf(AbortSignal);
    rerender(<HardwareHubView {...props({ ...base, activeCoreId: 'core-2' })} />);
    expect(oldSignal?.aborted).toBe(true);
    resolveDb({ dbPath: '/old-core/private.db', sizeBytes: 10, tables: [], activeTable: 'core_logs', rows: [] });
    await waitFor(() => expect(screen.queryByText(/old-core/)).not.toBeInTheDocument());
  });

  it('blocks duplicate console submissions while a request is running and ignores its late result after Core switch', async () => {
    let resolveConsole!: (value: { command: string; output: string; exitCode: number; timestamp: string; traceId: string }) => void;
    const pendingConsole = new Promise<{ command: string; output: string; exitCode: number; timestamp: string; traceId: string }>((resolve) => {
      resolveConsole = resolve;
    });
    const runConsole = vi.fn((_coreId: string, _command: string, _signal?: AbortSignal) => pendingConsole);
    const first = createMockCoreNode({ id: 'core-1', status: 'connected' });
    const second = createMockCoreNode({ id: 'core-2', status: 'connected' });
    const state = createMockAppState({
      activeCoreId: 'core-1',
      cores: [first, second],
      coreStatus: { ...createMockAppState().coreStatus, status: 'connected' },
    });
    const viewProps = {
      onUpdateVirtualPin: vi.fn(),
      onPublishMqtt: vi.fn(),
      onAddCore: vi.fn(),
      onConfigureCore: vi.fn(),
      onSyncCore: vi.fn(),
      onClearCoreLogs: vi.fn(),
      onInspectCoreDb: vi.fn(async (): Promise<CoreDbInspection | null> => null),
      onStartPermitJoin: vi.fn(),
      onNotifyError: vi.fn(),
    };
    const { rerender } = render(
      <HardwareHubView
        {...viewProps}
        state={state}
        onRunCoreConsole={runConsole}
      />
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Core Logs' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Console' }));
    const form = (await screen.findByPlaceholderText(/help \| status/i)).closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(runConsole).toHaveBeenCalledTimes(1);

    rerender(
      <HardwareHubView
        {...viewProps}
        state={{ ...state, activeCoreId: 'core-2' }}
        onRunCoreConsole={runConsole}
      />
    );
    expect(runConsole.mock.calls[0]?.[2]?.aborted).toBe(true);
    resolveConsole({ command: 'status', output: 'stale', exitCode: 0, timestamp: 'same', traceId: 'old-trace' });
    await waitFor(() => expect(screen.queryByText('$ status')).not.toBeInTheDocument());
  });

  it('preserves a console history row by traceId when newer rows are prepended', async () => {
    const state = createMockAppState({
      coreStatus: { ...createMockAppState().coreStatus, status: 'connected' },
    });
    const runConsole = vi.fn(async (_coreId: string, command: string) => ({
      command,
      output: `output ${command}`,
      exitCode: 0,
      timestamp: 'same-timestamp',
      traceId: command === 'status' ? 'trace-status' : 'trace-version',
    }));
    render(
      <HardwareHubView
        state={state}
        onUpdateVirtualPin={vi.fn()}
        onPublishMqtt={vi.fn()}
            onAddCore={vi.fn()}
        onConfigureCore={vi.fn()}
        onSyncCore={vi.fn()}
        onClearCoreLogs={vi.fn()}
        onInspectCoreDb={vi.fn(async () => null)}
        onRunCoreConsole={runConsole}
        onStartPermitJoin={vi.fn()}
            onNotifyError={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Core Logs' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Console' }));
    const commandInput = await screen.findByPlaceholderText(/help \| status/i);
    fireEvent.change(commandInput, { target: { value: 'status' } });
    fireEvent.submit(commandInput.closest('form')!);
    await waitFor(() => expect(screen.getByText('trace-status')).toBeInTheDocument());
    const statusRow = screen.getByText('trace-status').closest('.space-y-1');

    fireEvent.change(commandInput, { target: { value: 'version' } });
    fireEvent.submit(commandInput.closest('form')!);
    await waitFor(() => expect(screen.getByText('trace-version')).toBeInTheDocument());
    expect(screen.getByText('trace-status').closest('.space-y-1')).toBe(statusRow);
  });

  it('covers MQTT stream, Core logs/console/DB inspector, Nodes virtual pins, Spatial Map, and empty/disconnected states', async () => {
    const onUpdateVirtualPin = vi.fn();
    const onPublishMqtt = vi.fn();
    const onAddCore = vi.fn();
    const onConfigureCore = vi.fn();
    const onSyncCore = vi.fn();
    const onClearCoreLogs = vi.fn();
    const onInspectCoreDb = vi.fn(async (_cid: string, table?: string) => ({
      dbPath: '/var/lib/ruangkit.db',
      sizeBytes: 4096,
      tables: [
        { name: 'core_logs', rowCount: 2 },
        { name: 'devices', rowCount: 3 },
      ],
      activeTable: table || 'core_logs',
      rows: [{ id: 1, msg: 'ok' }],
    }));
    const onRunCoreConsole = vi.fn(async (_cid: string, cmd: string) => ({
      command: cmd,
      output: 'OK',
      exitCode: 0,
      timestamp: '2026-01-10T10:00:00.000Z',
      traceId: `tr-cmd-${cmd}`,
    }));
    const onStartPermitJoin = vi.fn();
    const onNotifyError = vi.fn();

    const state = createMockAppState({
      cores: [
        createMockCoreNode({ id: 'core-1', name: 'Core 1', status: 'connected' }),
        createMockCoreNode({ id: 'core-2', name: 'Core 2', status: 'disconnected' }),
      ],
      coreLogs: [
        { id: 'l1', coreId: 'core-1', timestamp: '2026-01-10T10:00:00Z', level: 'error', module: 'mqtt', message: 'err', deviceId: 'dev-1', traceparent: '00-t1-s1-01' },
        { id: 'l2', coreId: 'core-1', timestamp: '2026-01-10T10:01:00Z', level: 'warn', module: 'zigbee', message: 'warn' },
        { id: 'l3', coreId: 'core-1', timestamp: '2026-01-10T10:02:00Z', level: 'info', module: 'system', message: 'ok' },
      ],
    });
    state.microcontrollers[0].pins.push({
      pin: 'V4',
      label: 'Relay Toggle',
      dataType: 'boolean',
      direction: 'bidirectional',
      value: false,
      lastUpdated: '2026-01-10T10:00:00Z',
    });
    state.microcontrollers.push({
      ...state.microcontrollers[0],
      id: 'mcu-2',
      name: 'ESP8266 Garden',
      boardModel: 'ESP8266',
      mqttTopic: '',
      pins: [
        {
          pin: 'V5',
          label: 'Pulse Count',
          dataType: 'integer',
          direction: 'input',
          value: 12,
          lastUpdated: '2026-01-10T10:00:00Z',
        },
      ],
    });

    const { rerender } = render(
      <HardwareHubView
        state={state}
        onUpdateVirtualPin={onUpdateVirtualPin}
        onPublishMqtt={onPublishMqtt}
        onAddCore={onAddCore}
        onConfigureCore={onConfigureCore}
        onSyncCore={onSyncCore}
        onClearCoreLogs={onClearCoreLogs}
        onInspectCoreDb={onInspectCoreDb}
        onRunCoreConsole={onRunCoreConsole}
        onStartPermitJoin={onStartPermitJoin}
        onNotifyError={onNotifyError}
      />
    );

    // Header duplicates and multi-core strip are owned by the top navbar.
    expect(screen.queryByRole('button', { name: 'Cloud Broker' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sync Core' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pin' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();

    // Advanced -> MQTT Live
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('tab', { name: 'MQTT Live' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zigbee Join' }));
    expect(onStartPermitJoin).toHaveBeenCalledWith('core-1');

    const mqttForm = screen.getByLabelText('Topic').closest('form')!;
    fireEvent.submit(mqttForm);
    expect(screen.getByText('Topic required.')).toBeInTheDocument();
    expect(screen.getByText('Valid JSON required.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'home/lamp/set' } });
    fireEvent.change(screen.getByLabelText('JSON'), { target: { value: '[1,2]' } });
    fireEvent.submit(mqttForm);
    expect(screen.getByText('JSON object required.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('JSON'), { target: { value: '{"on":true}' } });
    fireEvent.submit(mqttForm);
    expect(onPublishMqtt).toHaveBeenCalledWith('home/lamp/set', { on: true }, 'core-1');

    // TAB 2: Core Logs -> Logs pane
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Core Logs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    fireEvent.click(screen.getByRole('button', { name: 'Core Setup' }));
    expect(onConfigureCore).toHaveBeenCalledWith('core-1');
    expect(onClearCoreLogs).toHaveBeenCalledWith('core-1');
    fireEvent.click(screen.getByRole('button', { name: 'mqtt' }));
    expect(screen.getByText('err')).toBeInTheDocument();

    // Console pane (lazy-loaded on explicit pane selection)
    fireEvent.click(screen.getByRole('tab', { name: 'Console' }));
    fireEvent.click(await screen.findByRole('button', { name: 'help' }));
    await waitFor(() => expect(onRunCoreConsole).toHaveBeenCalledWith('core-1', 'help', expect.any(AbortSignal)));
    expect(screen.getByText('$ help')).toBeInTheDocument();

    const consoleInput = await screen.findByPlaceholderText(/help \| status/i);
    fireEvent.change(consoleInput, { target: { value: '' } });
    fireEvent.submit(consoleInput.closest('form')!);
    expect(screen.getByText('Command required.')).toBeInTheDocument();

    fireEvent.change(consoleInput, { target: { value: 'status' } });
    fireEvent.submit(consoleInput.closest('form')!);
    await waitFor(() => expect(onRunCoreConsole).toHaveBeenCalledWith('core-1', 'status', expect.any(AbortSignal)));

    // DB pane (lazy-loaded on explicit pane selection)
    fireEvent.click(screen.getByRole('tab', { name: 'Database' }));
    expect(await screen.findByText(/Bounded preview: 1 row/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('devices (3)')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'devices (3)' }));
    await waitFor(() => expect(onInspectCoreDb).toHaveBeenCalledWith('core-1', 'devices', 25, expect.any(AbortSignal)));
    onInspectCoreDb.mockResolvedValueOnce(null as never);
    fireEvent.click(screen.getByRole('button', { name: 'core_logs (2)' }));
    await waitFor(() => expect(onInspectCoreDb).toHaveBeenCalledWith('core-1', 'core_logs', 25, expect.any(AbortSignal)));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(onInspectCoreDb).toHaveBeenCalledTimes(4));

    // TAB 3: Nodes
    fireEvent.click(screen.getByRole('tab', { name: 'Hardware' }));
    fireEvent.click(screen.getByRole('button', { name: /ESP32 Living/i }));
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle Relay Toggle' }));
    expect(onUpdateVirtualPin).toHaveBeenCalledWith('mcu-1', 'V4', true);
    fireEvent.click(screen.getByRole('button', { name: /ESP8266 Garden/i }));
    expect(screen.getByText('V5 · Pulse Count')).toBeInTheDocument();

    // TAB 4: Spatial Map
    fireEvent.click(screen.getByRole('tab', { name: 'Map' }));
    fireEvent.click(screen.getByRole('button', { name: /ESP32 Living/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Raka' }));

    // Empty / disconnected fallback checks across all subTabs
    const emptyDisconnected = createMockAppState({
      activeCoreId: '',
      cores: [],
      rooms: [{ id: 'r0', homeId: 'h1', name: 'Attic', floor: '2F', targetTemp: 25, icon: 'cpu', mapX: 0, mapY: 0 }],
      devices: [],
      microcontrollers: [],
      mqttEvents: [],
      coreLogs: [],
      members: [],
      cloudMqtt: undefined as unknown as typeof state.cloudMqtt,
      coreStatus: { status: 'disconnected', urlSet: false, tokenSet: false, tuyaLocalOnline: 0, zigbeeOnline: false },
    });

    rerender(
      <HardwareHubView
        state={emptyDisconnected}
        onUpdateVirtualPin={onUpdateVirtualPin}
        onPublishMqtt={onPublishMqtt}
        onAddCore={onAddCore}
        onConfigureCore={onConfigureCore}
        onSyncCore={onSyncCore}
        onClearCoreLogs={onClearCoreLogs}
        onInspectCoreDb={onInspectCoreDb}
        onRunCoreConsole={onRunCoreConsole}
        onStartPermitJoin={onStartPermitJoin}
        onNotifyError={onNotifyError}
      />
    );

    expect(screen.getByText('Attic')).toBeInTheDocument();

    // Empty map check
    rerender(
      <HardwareHubView
        state={{ ...emptyDisconnected, rooms: [] }}
        onUpdateVirtualPin={onUpdateVirtualPin}
        onPublishMqtt={onPublishMqtt}
        onAddCore={onAddCore}
        onConfigureCore={onConfigureCore}
        onSyncCore={onSyncCore}
        onClearCoreLogs={onClearCoreLogs}
        onInspectCoreDb={onInspectCoreDb}
        onRunCoreConsole={onRunCoreConsole}
        onStartPermitJoin={onStartPermitJoin}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.getByText('No rooms or hardware nodes configured yet.')).toBeInTheDocument();

    // Empty Nodes
    fireEvent.click(screen.getByRole('tab', { name: 'Hardware' }));
    expect(screen.getByText('No hardware nodes registered yet')).toBeInTheDocument();
    expect(screen.queryByText('Select a node.')).toBeNull();

    // Empty MQTT stream
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('tab', { name: 'MQTT Live' }));
    expect(screen.getByText(/Waiting for Core telemetry/)).toBeInTheDocument();

    // Core Logs empty states when disconnected vs connected vs no urlSet
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Core Logs' }));
    expect(screen.getByText(/Connect RuangKitCore to manage MQTT/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Core' }));
    expect(onAddCore).toHaveBeenCalledTimes(1);

    // Console submit while !state.activeCoreId
    fireEvent.click(screen.getByRole('tab', { name: 'Console' }));
    const disconnectedConsoleInput = await screen.findByPlaceholderText(/help \| status/i);
    fireEvent.change(disconnectedConsoleInput, { target: { value: 'help' } });
    fireEvent.submit(disconnectedConsoleInput.closest('form')!);
    expect(onRunCoreConsole).toHaveBeenCalledTimes(2);
  });

  it('covers Core pane console/DB null results and connected/no-url fallback messages', async () => {
    const onInspectCoreDb = vi.fn(async () => null);
    const onRunCoreConsole = vi.fn(async () => null);

    const noUrlConnected = createMockAppState({
      cores: [createMockCoreNode({ id: 'core-1', urlSet: false, status: 'connected' })],
      coreStatus: { status: 'connected', urlSet: false, tokenSet: false, tuyaLocalOnline: 0, zigbeeOnline: false },
      coreLogs: [],
    });

    const { rerender } = render(
      <HardwareHubView
        state={noUrlConnected}
        onUpdateVirtualPin={vi.fn()}
        onPublishMqtt={vi.fn()}
            onAddCore={vi.fn()}
        onConfigureCore={vi.fn()}
        onSyncCore={vi.fn()}
        onClearCoreLogs={vi.fn()}
        onInspectCoreDb={onInspectCoreDb}
        onRunCoreConsole={onRunCoreConsole}
        onStartPermitJoin={vi.fn()}
            onNotifyError={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Core Logs' }));
    expect(screen.getByText('No Core logs yet.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Console' }));
    expect(await screen.findByText(/Direct HTTP Core URL is required for remote terminal access/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'help' }));
    await waitFor(() => expect(onRunCoreConsole).toHaveBeenCalledTimes(1));
    fireEvent.submit(screen.getByPlaceholderText(/help \| status/i).closest('form')!);
    await waitFor(() => expect(onRunCoreConsole).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('tab', { name: 'Database' }));
    expect(await screen.findByText(/Direct HTTP Core URL required to inspect remote SQLite tables/)).toBeInTheDocument();
    await waitFor(() => expect(onInspectCoreDb).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(onInspectCoreDb).toHaveBeenCalledTimes(2));

    // With urlSet + connected empty DB & console
    const urlConnected = createMockAppState({
      cores: [createMockCoreNode({ id: 'core-1', urlSet: true, status: 'connected' })],
      coreStatus: { status: 'connected', urlSet: true, tokenSet: true, tuyaLocalOnline: 0, zigbeeOnline: false },
      coreLogs: [],
    });
    rerender(
      <HardwareHubView
        state={urlConnected}
        onUpdateVirtualPin={vi.fn()}
        onPublishMqtt={vi.fn()}
            onAddCore={vi.fn()}
        onConfigureCore={vi.fn()}
        onSyncCore={vi.fn()}
        onClearCoreLogs={vi.fn()}
        onInspectCoreDb={onInspectCoreDb}
        onRunCoreConsole={onRunCoreConsole}
        onStartPermitJoin={vi.fn()}
            onNotifyError={vi.fn()}
      />
    );
    expect(await screen.findByText(/Select a table to inspect sanitized SQLite rows/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Console' }));
    expect(await screen.findByText(/Ready.*Run help/)).toBeInTheDocument();

    // Disconnected with urlSet
    const urlDisconnected = createMockAppState({
      cores: [createMockCoreNode({ id: 'core-1', urlSet: true, status: 'disconnected' })],
      coreStatus: { status: 'disconnected', urlSet: true, tokenSet: true, tuyaLocalOnline: 0, zigbeeOnline: false },
    });
    rerender(
      <HardwareHubView
        state={urlDisconnected}
        onUpdateVirtualPin={vi.fn()}
        onPublishMqtt={vi.fn()}
            onAddCore={vi.fn()}
        onConfigureCore={vi.fn()}
        onSyncCore={vi.fn()}
        onClearCoreLogs={vi.fn()}
        onInspectCoreDb={onInspectCoreDb}
        onRunCoreConsole={onRunCoreConsole}
        onStartPermitJoin={vi.fn()}
            onNotifyError={vi.fn()}
      />
    );
    expect(await screen.findByText('Connect RuangKitCore first.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Database' }));
    expect(await screen.findByText('Connect RuangKitCore first.')).toBeInTheDocument();
  });
});

describe('HardwareHubView pagination and bounded preview', () => {
  it('paginates MQTT packets, Core logs, and MCU nodes while preserving filters and live updates', async () => {
    const base = createMockAppState();
    const state = createMockAppState({
      activeCoreId: 'core-1',
      cores: [createMockCoreNode({ id: 'core-1', name: 'Core 1', status: 'connected' })],
      coreStatus: { ...base.coreStatus, status: 'connected', urlSet: true },
      mqttEvents: Array.from({ length: 60 }, (_, index) => ({
        ...base.mqttEvents[0],
        id: `pg-pkt-${index}`,
        coreId: 'core-1',
        topic: `pkt/topic/${index + 1}`,
        traceparent: `00-pkt${index}-span-01`,
      })),
      coreLogs: Array.from({ length: 60 }, (_, index) => ({
        ...base.coreLogs[0],
        id: `pg-log-${index}`,
        coreId: 'core-1',
        module: index % 2 === 0 ? ('mqtt' as const) : ('zigbee' as const),
        message: `hw-log-${index + 1}`,
      })),
      microcontrollers: Array.from({ length: 45 }, (_, index) => ({
        ...base.microcontrollers[0],
        id: `pg-mcu-${index}`,
        coreId: 'core-1',
        name: `Hub Node ${index + 1}`,
      })),
    });
    const inspectDb = vi.fn(async () => ({
      dbPath: '/var/lib/ruangkit.db',
      sizeBytes: 4096,
      tables: [{ name: 'core_logs', rowCount: 60 }],
      activeTable: 'core_logs',
      rows: Array.from({ length: 25 }, (_, index) => ({ id: index + 1 })),
    }));
    const viewProps = {
      onUpdateVirtualPin: vi.fn(),
      onPublishMqtt: vi.fn(),
      onAddCore: vi.fn(),
      onConfigureCore: vi.fn(),
      onSyncCore: vi.fn(),
      onClearCoreLogs: vi.fn(),
      onInspectCoreDb: inspectDb,
      onRunCoreConsole: vi.fn(async () => null),
      onStartPermitJoin: vi.fn(),
      onNotifyError: vi.fn(),
    };
    const { rerender } = render(<HardwareHubView {...viewProps} state={state} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('tab', { name: 'MQTT Live' }));

    expect(screen.getByText('60 total')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–25')).toBeInTheDocument();
    expect(screen.getByText('1/3')).toBeInTheDocument();
    expect(screen.getByText('pkt/topic/1')).toBeInTheDocument();
    expect(screen.queryByText('pkt/topic/26')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('2/3')).toBeInTheDocument();
    expect(screen.getByText('pkt/topic/26')).toBeInTheDocument();
    expect(screen.queryByText('pkt/topic/1')).toBeNull();

    // Live telemetry prepends an item but does not yank the user back to page 1.
    rerender(
      <HardwareHubView
        {...viewProps}
        state={{
          ...state,
          mqttEvents: [
            {
              ...base.mqttEvents[0],
              id: 'pg-pkt-new',
              coreId: 'core-1',
              topic: 'pkt/topic/live',
              traceparent: '00-pktnew-span-01',
            },
            ...state.mqttEvents,
          ],
        }}
      />
    );
    expect(screen.getByText('2/3')).toBeInTheDocument();

    // Core logs pagination + module filter resets to page 1.
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Core Logs' }));
    expect(screen.getByText('60 total')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–25')).toBeInTheDocument();
    expect(screen.getByText('hw-log-1')).toBeInTheDocument();
    expect(screen.queryByText('hw-log-26')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'mqtt' }));
    expect(screen.getByText('30 total')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–25')).toBeInTheDocument();
    expect(screen.getByText('hw-log-1')).toBeInTheDocument();
    expect(screen.queryByText('hw-log-2')).toBeNull();
    fireEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    fireEvent.click(screen.getByRole('option', { name: '100' }));
    expect(screen.getByText('Showing 1–30')).toBeInTheDocument();
    expect(screen.getByText('1/1')).toBeInTheDocument();

    // DB inspector clearly labels its bounded preview and reports table total.
    fireEvent.click(screen.getByRole('tab', { name: 'Database' }));
    expect(
      await screen.findByText(/Bounded preview: 25 row\(s\) \(max 25 per request; not the full table\)/)
    ).toBeInTheDocument();
    expect(await screen.findByText('Table reports 60 row(s)')).toBeInTheDocument();

    // MCU nodes: search + pagination.
    fireEvent.click(screen.getByRole('tab', { name: 'Hardware' }));
    expect(screen.getAllByRole('button', { name: /Hub Node \d+/ })).toHaveLength(20);
    expect(screen.getByText('45 total')).toBeInTheDocument();
    expect(screen.getByText('1/3')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('2/3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Hub Node 21/ })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search nodes'), { target: { value: 'Hub Node 45' } });
    expect(screen.getAllByRole('button', { name: /Hub Node \d+/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: /Hub Node 45/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  });

  it('bounds console output in consoleHistory before storing and copies bounded output', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const state = createMockAppState({
      coreStatus: { ...createMockAppState().coreStatus, status: 'connected' },
    });
    const runConsole = vi.fn(async (_coreId: string, command: string) => ({
      command,
      output: 'A'.repeat(20_000),
      exitCode: 0,
      timestamp: '2027-01-01T00:00:00.000Z',
      traceId: 'trace-large',
    }));
    render(
      <HardwareHubView
        state={state}
        onUpdateVirtualPin={vi.fn()}
        onPublishMqtt={vi.fn()}
        onAddCore={vi.fn()}
        onConfigureCore={vi.fn()}
        onSyncCore={vi.fn()}
        onClearCoreLogs={vi.fn()}
        onInspectCoreDb={vi.fn(async () => null)}
        onRunCoreConsole={runConsole}
        onStartPermitJoin={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Core Logs' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Console' }));
    fireEvent.click(screen.getByRole('button', { name: 'help' }));

    expect(await screen.findByText(/output truncated at 16 KB/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0]?.[0] as string;
    expect(copied).toContain('output truncated at 16 KB');
    expect(copied.length).toBeLessThan(16_500);
  });

  it('enforces a strict 16 KB UTF-8 byte limit including the truncation marker and rejects suffix bypass', async () => {
    const { boundConsoleOutput, MAX_CONSOLE_OUTPUT_BYTES } = await import('../../../src/features/hardware/useHardwareHub.ts');
    const oversizedWithSuffix = `${'🚀'.repeat(5000)}\n… [output truncated at 16 KB]`;
    const bounded = boundConsoleOutput(oversizedWithSuffix);
    const byteLength = new TextEncoder().encode(bounded).byteLength;
    expect(byteLength).toBeLessThanOrEqual(MAX_CONSOLE_OUTPUT_BYTES);
    expect(bounded.endsWith('\n… [output truncated at 16 KB]')).toBe(true);
  });

  it('defaults to Overview with human-readable hub health, empty state guidance, and Settings/Observability links', () => {
    const onOpenConnections = vi.fn();
    const onOpenObservability = vi.fn();
    const emptyState = createMockAppState({
      activeCoreId: '',
      cores: [],
      coreStatus: { ...createMockAppState().coreStatus, status: 'unconfigured' },
    });
    render(
      <HardwareHubView
        state={emptyState}
        onUpdateVirtualPin={vi.fn()}
        onPublishMqtt={vi.fn()}
        onAddCore={vi.fn()}
        onConfigureCore={vi.fn()}
        onSyncCore={vi.fn()}
        onClearCoreLogs={vi.fn()}
        onInspectCoreDb={vi.fn(async () => null)}
        onRunCoreConsole={vi.fn(async () => null)}
        onStartPermitJoin={vi.fn()}
        onNotifyError={vi.fn()}
        onOpenConnections={onOpenConnections}
        onOpenObservability={onOpenObservability}
      />
    );
    expect(screen.getByRole('heading', { name: 'Hubs' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByText('Not configured').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Pair your first RuangKitCore hub')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Settings → Connections' })[0]);
    expect(onOpenConnections).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByRole('button', { name: 'Observability' })[0]);
    expect(onOpenObservability).toHaveBeenCalledTimes(1);

    // Accessible tablist keyboard navigation (ArrowRight / End / Home)
    const overviewTab = screen.getByRole('tab', { name: 'Overview' });
    fireEvent.keyDown(overviewTab, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Hardware' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Hardware' }), { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Advanced' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Advanced' }), { key: 'Home' });
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
  });

  it('distinguishes unknown integration telemetry from offline and not-configured states', () => {
    const base = createMockAppState();
    const stateWithUnknowns = createMockAppState({
      activeCoreId: 'core-1',
      cores: [{ ...createMockCoreNode({ id: 'core-1', name: 'Home', status: 'connected' }), zigbeeOnline: undefined as unknown as boolean }],
      coreStatus: {
        ...base.coreStatus,
        status: 'connected',
        tuyaLocalOnline: undefined as unknown as number,
        zigbeeOnline: undefined as unknown as boolean,
      },
      tuyaStatus: { ...base.tuyaStatus, clientIdSet: false, localDevicesOnline: 0 },
      cloudMqtt: undefined,
    });
    render(
      <HardwareHubView
        state={stateWithUnknowns}
        onUpdateVirtualPin={vi.fn()}
        onPublishMqtt={vi.fn()}
        onAddCore={vi.fn()}
        onConfigureCore={vi.fn()}
        onSyncCore={vi.fn()}
        onClearCoreLogs={vi.fn()}
        onInspectCoreDb={vi.fn(async () => null)}
        onRunCoreConsole={vi.fn(async () => null)}
        onStartPermitJoin={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );
    expect(screen.getAllByText('Unknown')).toHaveLength(2);
    expect(screen.queryByText('Offline')).toBeNull();
  });

  it('links tabpanels via aria-controls/aria-labelledby and reflects active hub status on switch (#60)', () => {
    const state = createMockAppState({
      activeCoreId: 'core-1',
      cores: [
        createMockCoreNode({ id: 'core-1', name: 'Hub Alpha', status: 'connected' }),
        createMockCoreNode({ id: 'core-2', name: 'Hub Beta', status: 'disconnected', error: 'Peer offline' }),
      ],
    });
    const { rerender } = render(
      <HardwareHubView
        state={state}
        onUpdateVirtualPin={vi.fn()}
        onPublishMqtt={vi.fn()}
        onAddCore={vi.fn()}
        onConfigureCore={vi.fn()}
        onSyncCore={vi.fn()}
        onClearCoreLogs={vi.fn()}
        onInspectCoreDb={vi.fn(async () => null)}
        onRunCoreConsole={vi.fn(async () => null)}
        onStartPermitJoin={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );

    const overviewTab = screen.getByRole('tab', { name: 'Overview' });
    const panel = screen.getByRole('tabpanel');
    expect(overviewTab).toHaveAttribute('aria-controls', panel.id);
    expect(panel).toHaveAttribute('aria-labelledby', overviewTab.id);
    expect(screen.getByText('Hub Alpha')).toBeInTheDocument();
    expect(screen.getAllByText('Connected').length).toBeGreaterThan(0);

    rerender(
      <HardwareHubView
        state={{ ...state, activeCoreId: 'core-2' }}
        onUpdateVirtualPin={vi.fn()}
        onPublishMqtt={vi.fn()}
        onAddCore={vi.fn()}
        onConfigureCore={vi.fn()}
        onSyncCore={vi.fn()}
        onClearCoreLogs={vi.fn()}
        onInspectCoreDb={vi.fn(async () => null)}
        onRunCoreConsole={vi.fn(async () => null)}
        onStartPermitJoin={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );
    expect(screen.getByText('Hub Beta')).toBeInTheDocument();
    expect(screen.getAllByText('Disconnected').length).toBeGreaterThan(0);
    expect(screen.getByText('Peer offline')).toBeInTheDocument();
  });
});
