// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { HardwareHubView } from '../../../../../src/components/views/HardwareHubView';
import { createMockAppState, createMockCoreNode } from '../../../../fixtures/mockAppState';

describe('src/components/views/HardwareHubView', () => {
  it('discards an in-flight DB response after switching active Core', async () => {
    let resolveDb!: (value: { dbPath: string; sizeBytes: number; tables: []; activeTable: string; rows: [] }) => void;
    const pending = new Promise<{ dbPath: string; sizeBytes: number; tables: []; activeTable: string; rows: [] }>((resolve) => { resolveDb = resolve; });
    const inspect = vi.fn((_coreId: string, _table: string, _limit: number, _signal?: AbortSignal) => pending);
    const core1 = createMockCoreNode({ id: 'core-1', status: 'connected' });
    const core2 = createMockCoreNode({ id: 'core-2', status: 'connected' });
    const base = createMockAppState({ activeCoreId: 'core-1', cores: [core1, core2], coreStatus: { ...createMockAppState().coreStatus, status: 'connected' } });
    const props = (state: ReturnType<typeof createMockAppState>) => ({
      state,
      onUpdateVirtualPin: vi.fn(), onPublishMqtt: vi.fn(), onConfigureMqtt: vi.fn(), onSelectCore: vi.fn(),
      onAddCore: vi.fn(), onConfigureCore: vi.fn(), onSyncCore: vi.fn(), onClearCoreLogs: vi.fn(),
      onInspectCoreDb: inspect, onRunCoreConsole: vi.fn(), onStartPermitJoin: vi.fn(), onOpenProvision: vi.fn(),
      onOpenAddWidget: vi.fn(), onNotifyError: vi.fn(),
    });
    const { rerender } = render(<HardwareHubView {...props(base)} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Core' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Core Logs' }));
    fireEvent.click(screen.getByRole('button', { name: 'DB' }));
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
      onConfigureMqtt: vi.fn(),
      onSelectCore: vi.fn(),
      onAddCore: vi.fn(),
      onConfigureCore: vi.fn(),
      onSyncCore: vi.fn(),
      onClearCoreLogs: vi.fn(),
      onInspectCoreDb: vi.fn(async () => null),
      onStartPermitJoin: vi.fn(),
      onOpenProvision: vi.fn(),
      onOpenAddWidget: vi.fn(),
      onNotifyError: vi.fn(),
    };
    const { rerender } = render(
      <HardwareHubView
        {...viewProps}
        state={state}
        onRunCoreConsole={runConsole}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Core Logs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Console' }));
    const form = screen.getByPlaceholderText(/help \| status/i).closest('form')!;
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
        onConfigureMqtt={vi.fn()}
        onSelectCore={vi.fn()}
        onAddCore={vi.fn()}
        onConfigureCore={vi.fn()}
        onSyncCore={vi.fn()}
        onClearCoreLogs={vi.fn()}
        onInspectCoreDb={vi.fn(async () => null)}
        onRunCoreConsole={runConsole}
        onStartPermitJoin={vi.fn()}
        onOpenProvision={vi.fn()}
        onOpenAddWidget={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Core Logs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Console' }));
    const commandInput = screen.getByPlaceholderText(/help \| status/i);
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
    const onConfigureMqtt = vi.fn();
    const onSelectCore = vi.fn();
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
      traceId: 'tr-cmd',
    }));
    const onStartPermitJoin = vi.fn();
    const onOpenProvision = vi.fn();
    const onOpenAddWidget = vi.fn();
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
      boardModel: 'NodeMCU',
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
        onConfigureMqtt={onConfigureMqtt}
        onSelectCore={onSelectCore}
        onAddCore={onAddCore}
        onConfigureCore={onConfigureCore}
        onSyncCore={onSyncCore}
        onClearCoreLogs={onClearCoreLogs}
        onInspectCoreDb={onInspectCoreDb}
        onRunCoreConsole={onRunCoreConsole}
        onStartPermitJoin={onStartPermitJoin}
        onOpenProvision={onOpenProvision}
        onOpenAddWidget={onOpenAddWidget}
        onNotifyError={onNotifyError}
      />
    );

    // Header actions & Core switcher
    fireEvent.click(screen.getAllByRole('button', { name: 'Core' })[0]);
    expect(onConfigureCore).toHaveBeenCalledWith('core-1');
    fireEvent.click(screen.getByRole('button', { name: 'Cloud Broker' }));
    expect(onConfigureMqtt).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Sync Core' }));
    expect(onSyncCore).toHaveBeenCalledWith('core-1');
    fireEvent.click(screen.getByRole('button', { name: 'Pin' }));
    expect(onOpenAddWidget).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onOpenProvision).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Core 2/i }));
    expect(onSelectCore).toHaveBeenCalledWith('core-2');
    fireEvent.click(screen.getAllByRole('button', { name: 'Core' })[1]);
    expect(onAddCore).toHaveBeenCalledTimes(1);

    // TAB 1: MQTT Live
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
    fireEvent.click(screen.getByRole('button', { name: 'Core Logs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    fireEvent.click(screen.getByRole('button', { name: 'Core Setup' }));
    expect(onClearCoreLogs).toHaveBeenCalledWith('core-1');
    fireEvent.click(screen.getByRole('button', { name: 'mqtt' }));
    expect(screen.getByText('err')).toBeInTheDocument();

    // Console pane
    fireEvent.click(screen.getByRole('button', { name: 'Console' }));
    fireEvent.click(screen.getByRole('button', { name: 'help' }));
    await waitFor(() => expect(onRunCoreConsole).toHaveBeenCalledWith('core-1', 'help', expect.any(AbortSignal)));
    expect(screen.getByText('$ help')).toBeInTheDocument();

    const consoleInput = screen.getByPlaceholderText(/help \| status/i);
    fireEvent.change(consoleInput, { target: { value: '' } });
    fireEvent.submit(consoleInput.closest('form')!);
    expect(screen.getByText('Command required.')).toBeInTheDocument();

    fireEvent.change(consoleInput, { target: { value: 'status' } });
    fireEvent.submit(consoleInput.closest('form')!);
    await waitFor(() => expect(onRunCoreConsole).toHaveBeenCalledWith('core-1', 'status', expect.any(AbortSignal)));

    // DB pane
    fireEvent.click(screen.getByRole('button', { name: 'DB' }));
    await waitFor(() => expect(screen.getByText('devices (3)')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'devices (3)' }));
    await waitFor(() => expect(onInspectCoreDb).toHaveBeenCalledWith('core-1', 'devices', 25, expect.any(AbortSignal)));
    onInspectCoreDb.mockResolvedValueOnce(null as never);
    fireEvent.click(screen.getByRole('button', { name: 'core_logs (2)' }));
    await waitFor(() => expect(onInspectCoreDb).toHaveBeenCalledWith('core-1', 'core_logs', 25, expect.any(AbortSignal)));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(onInspectCoreDb).toHaveBeenCalledTimes(4));

    // TAB 3: Nodes
    fireEvent.click(screen.getByRole('button', { name: 'Nodes' }));
    fireEvent.click(screen.getByRole('button', { name: /ESP32 Living/i }));
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle Relay Toggle' }));
    expect(onUpdateVirtualPin).toHaveBeenCalledWith('mcu-1', 'V4', true);
    fireEvent.click(screen.getByRole('button', { name: /ESP8266 Garden/i }));
    expect(screen.getByText('V5 · Pulse Count')).toBeInTheDocument();

    // TAB 4: Spatial Map
    fireEvent.click(screen.getByRole('button', { name: 'Spatial Map' }));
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
        onConfigureMqtt={onConfigureMqtt}
        onSelectCore={onSelectCore}
        onAddCore={onAddCore}
        onConfigureCore={onConfigureCore}
        onSyncCore={onSyncCore}
        onClearCoreLogs={onClearCoreLogs}
        onInspectCoreDb={onInspectCoreDb}
        onRunCoreConsole={onRunCoreConsole}
        onStartPermitJoin={onStartPermitJoin}
        onOpenProvision={onOpenProvision}
        onOpenAddWidget={onOpenAddWidget}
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
        onConfigureMqtt={onConfigureMqtt}
        onSelectCore={onSelectCore}
        onAddCore={onAddCore}
        onConfigureCore={onConfigureCore}
        onSyncCore={onSyncCore}
        onClearCoreLogs={onClearCoreLogs}
        onInspectCoreDb={onInspectCoreDb}
        onRunCoreConsole={onRunCoreConsole}
        onStartPermitJoin={onStartPermitJoin}
        onOpenProvision={onOpenProvision}
        onOpenAddWidget={onOpenAddWidget}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.getByText('No rooms or hardware nodes configured yet.')).toBeInTheDocument();

    // Empty Nodes
    fireEvent.click(screen.getByRole('button', { name: 'Nodes' }));
    expect(screen.getByText('No active nodes yet.')).toBeInTheDocument();
    expect(screen.getByText('Select a node.')).toBeInTheDocument();

    // Empty MQTT stream
    fireEvent.click(screen.getByRole('button', { name: 'MQTT Live' }));
    expect(screen.getByText(/Waiting for Core telemetry/)).toBeInTheDocument();

    // Core Logs empty states when disconnected vs connected vs no urlSet
    fireEvent.click(screen.getByRole('button', { name: 'Core Logs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Logs' }));
    expect(screen.getByText(/Connect RuangKitCore to manage MQTT/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Add Core' })[0]);
    expect(onAddCore).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Add Core' })[1]);
    expect(onAddCore).toHaveBeenCalledTimes(3);

    // Console submit while !state.activeCoreId
    fireEvent.click(screen.getByRole('button', { name: 'Console' }));
    const disconnectedConsoleInput = screen.getByPlaceholderText(/help \| status/i);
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
        onConfigureMqtt={vi.fn()}
        onSelectCore={vi.fn()}
        onAddCore={vi.fn()}
        onConfigureCore={vi.fn()}
        onSyncCore={vi.fn()}
        onClearCoreLogs={vi.fn()}
        onInspectCoreDb={onInspectCoreDb}
        onRunCoreConsole={onRunCoreConsole}
        onStartPermitJoin={vi.fn()}
        onOpenProvision={vi.fn()}
        onOpenAddWidget={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Core Logs' }));
    expect(screen.getByText('No Core logs yet.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Console' }));
    expect(screen.getByText(/Direct HTTP Core URL is required for remote terminal access/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'help' }));
    await waitFor(() => expect(onRunCoreConsole).toHaveBeenCalledTimes(1));
    fireEvent.submit(screen.getByPlaceholderText(/help \| status/i).closest('form')!);
    await waitFor(() => expect(onRunCoreConsole).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('button', { name: 'DB' }));
    await waitFor(() => expect(onInspectCoreDb).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/Direct HTTP Core URL required to inspect remote SQLite tables/)).toBeInTheDocument();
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
        onConfigureMqtt={vi.fn()}
        onSelectCore={vi.fn()}
        onAddCore={vi.fn()}
        onConfigureCore={vi.fn()}
        onSyncCore={vi.fn()}
        onClearCoreLogs={vi.fn()}
        onInspectCoreDb={onInspectCoreDb}
        onRunCoreConsole={onRunCoreConsole}
        onStartPermitJoin={vi.fn()}
        onOpenProvision={vi.fn()}
        onOpenAddWidget={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );
    expect(screen.getByText(/Select a table to inspect sanitized SQLite rows/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Console' }));
    expect(screen.getByText(/Ready\. Run help/)).toBeInTheDocument();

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
        onConfigureMqtt={vi.fn()}
        onSelectCore={vi.fn()}
        onAddCore={vi.fn()}
        onConfigureCore={vi.fn()}
        onSyncCore={vi.fn()}
        onClearCoreLogs={vi.fn()}
        onInspectCoreDb={onInspectCoreDb}
        onRunCoreConsole={onRunCoreConsole}
        onStartPermitJoin={vi.fn()}
        onOpenProvision={vi.fn()}
        onOpenAddWidget={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );
    expect(screen.getByText('Connect RuangKitCore first.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'DB' }));
    expect(screen.getByText('Connect RuangKitCore first.')).toBeInTheDocument();
  });
});
