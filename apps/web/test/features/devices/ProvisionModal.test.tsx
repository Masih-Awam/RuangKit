// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { ProvisionModal } from '../../../src/features/devices/ProvisionModal.tsx';
import { createMockAppState, createMockCoreNode } from '../../fixtures/mockAppState.ts';
import type { CoreNode } from '@ruangkit/contracts';

function stateWithCore(
  coreOverrides: Partial<CoreNode> = {},
  appOverrides: Parameters<typeof createMockAppState>[0] = {}
) {
  const core = createMockCoreNode({ id: 'core-1', name: 'Core 1', ...coreOverrides });
  return createMockAppState({
    activeCoreId: core.id,
    cores: [core],
    tuyaStatus: core.tuyaStatus,
    ...appOverrides,
  });
}

function baseProps(state = stateWithCore()) {
  return {
    open: true,
    state,
    onClose: vi.fn(),
    onProvision: vi.fn().mockReturnValue('tp-provision'),
    onDiscoverTuyaLocal: vi.fn().mockReturnValue('tp-discover'),
    onConnectTuyaLocal: vi.fn().mockReturnValue('tp-connect'),
    onConfigureTuyaCloud: vi.fn().mockReturnValue('tp-cloud-config'),
    onSyncTuyaCloud: vi.fn().mockReturnValue('tp-cloud-sync'),
    onStartZigbeeJoin: vi.fn().mockReturnValue('tp-zigbee'),
    onOpenAddCore: vi.fn(),
    onOpenCoreSettings: vi.fn(),
    onOpenMqttConnect: vi.fn(),
    onOpenHardwareHub: vi.fn(),
    onNotifyError: vi.fn(),
  };
}

describe('ProvisionModal onboarding routing and prerequisites', () => {
  it('shows four integration choices, actionable no-Core recovery, and resumes the selected flow after Core appears', () => {
    const props = baseProps(createMockAppState({ cores: [], activeCoreId: '' }));
    const { rerender } = render(<ProvisionModal {...props} />);

    for (const label of ['Tuya Local', 'Tuya Cloud', 'Zigbee', 'MQTT']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByText('Add a Core first to connect devices.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Tuya Device ID')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add Core' }));
    expect(props.onOpenAddCore).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Tuya Cloud' }));
    expect(screen.getByRole('button', { name: 'Tuya Cloud' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    const unconfiguredCore = createMockCoreNode({
      id: 'core-1',
      name: 'Core 1',
      tuyaStatus: {
        ...createMockCoreNode().tuyaStatus,
        cloudStatus: 'needs_credentials',
        clientIdSet: false,
      },
    });
    const withCore = createMockAppState({
      activeCoreId: 'core-1',
      cores: [unconfiguredCore],
      tuyaStatus: unconfiguredCore.tuyaStatus,
    });
    rerender(<ProvisionModal {...props} state={withCore} />);
    expect(screen.queryByText('Add a Core first to connect devices.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Tuya Cloud' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByLabelText('Access ID')).toBeInTheDocument();
  });

  it('allows direct HTTP Core without Cloud Broker but explains Cloud MQTT and offline prerequisites honestly', () => {
    const directState = stateWithCore(
      {},
      {
        cloudMqtt: {
          ...stateWithCore().cloudMqtt,
          status: 'unconfigured',
          brokerUrl: '',
          connectedCoreKeys: [],
        },
      }
    );
    const directProps = baseProps(directState);
    const { rerender } = render(<ProvisionModal {...directProps} />);
    expect(screen.queryByText(/Cloud Broker/i)).toBeNull();
    expect(screen.getByLabelText('Tuya Device ID')).toBeInTheDocument();

    const cloudOnlyCore = createMockCoreNode({
      id: 'core-1',
      name: 'Cloud Core',
      transportMode: 'cloud-mqtt',
      urlSet: false,
      tokenSet: false,
      coreKey: 'rkc-cloud-01',
      status: 'connected',
    });
    const cloudOnlyState = createMockAppState({
      activeCoreId: 'core-1',
      cores: [cloudOnlyCore],
      cloudMqtt: {
        ...createMockAppState().cloudMqtt,
        status: 'disconnected',
        connectedCoreKeys: [],
      },
    });
    rerender(<ProvisionModal {...directProps} state={cloudOnlyState} />);
    expect(screen.getByText(/This Core uses Cloud MQTT/i)).toBeInTheDocument();
    expect(screen.queryByLabelText('Tuya Device ID')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Core settings' }));
    expect(directProps.onOpenCoreSettings).toHaveBeenCalledWith('core-1');
    fireEvent.click(screen.getByRole('button', { name: 'Cloud Broker' }));
    expect(directProps.onOpenMqttConnect).toHaveBeenCalledTimes(1);

    const offlineState = stateWithCore({ status: 'disconnected', error: 'unreachable' });
    rerender(<ProvisionModal {...directProps} state={offlineState} />);
    expect(screen.getByText(/Core 1 is disconnected/i)).toBeInTheDocument();
    expect(screen.queryByLabelText('Tuya Device ID')).toBeNull();
  });

  it('shows a Core selector only when multiple Cores exist and auto-selects the active Core', () => {
    const twoCores = createMockAppState({
      activeCoreId: 'core-2',
      cores: [
        createMockCoreNode({ id: 'core-1', name: 'Core One' }),
        createMockCoreNode({ id: 'core-2', name: 'Core Two' }),
      ],
    });
    const { rerender } = render(<ProvisionModal {...baseProps(twoCores)} />);
    const select = screen.getByRole('combobox', { name: 'Core' });
    expect(select).toHaveTextContent('Core Two');
    fireEvent.click(select);
    fireEvent.click(screen.getByRole('option', { name: 'Core One' }));
    expect(select).toHaveTextContent('Core One');

    rerender(<ProvisionModal {...baseProps(stateWithCore())} />);
    expect(screen.queryByLabelText('Core')).toBeNull();
    expect(screen.getByText(/Core: Core 1/)).toBeInTheDocument();
  });
});

describe('ProvisionModal Tuya Local flow', () => {
  it('scans LAN, shows actual results, fills selected device, validates manual entry, and waits for acknowledgement', () => {
    const props = baseProps();
    const { rerender } = render(<ProvisionModal {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'Scan LAN' }));
    expect(props.onDiscoverTuyaLocal).toHaveBeenCalledWith('core-1');
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server confirmation/i);

    const discoveredCore = createMockCoreNode({
      id: 'core-1',
      name: 'Core 1',
      tuyaStatus: {
        ...createMockCoreNode().tuyaStatus,
        discoveredLan: [{ id: 'lan-1', ip: '192.168.1.50', version: '3.4', productKey: 'pk' }],
      },
    });
    const discoveredState = createMockAppState({
      activeCoreId: 'core-1',
      cores: [discoveredCore],
      tuyaStatus: discoveredCore.tuyaStatus,
    });
    rerender(
      <ProvisionModal
        {...props}
        state={discoveredState}
        commandResult={{ seq: 1, action: 'tuya:local:discover', traceparent: 'tp-discover', ok: true }}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/Scan complete/i);
    expect(screen.getByText('Tuya Device (lan-1)')).toBeInTheDocument();
    expect(screen.getByText(/192\.168\.1\.50 · v3\.4/)).toBeInTheDocument();

    fireEvent.click(screen.getByText('Tuya Device (lan-1)').closest('button')!);
    expect(screen.getByLabelText('Tuya Device ID')).toHaveValue('lan-1');
    expect(screen.getByLabelText('Device IP')).toHaveValue('192.168.1.50');
    expect(screen.getByRole('combobox', { name: 'Protocol Version' })).toHaveTextContent('v3.4');

    fireEvent.click(screen.getByRole('button', { name: 'Connect Local Device' }));
    expect(screen.getByText('Local key required.')).toBeInTheDocument();
    expect(props.onConnectTuyaLocal).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Local Key'), { target: { value: 'secret-key' } });
    fireEvent.change(screen.getByLabelText('Local device name'), { target: { value: 'Hall Plug' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect Local Device' }));
    expect(props.onConnectTuyaLocal).toHaveBeenCalledWith({
      coreId: 'core-1',
      deviceId: 'lan-1',
      localKey: 'secret-key',
      ip: '192.168.1.50',
      version: '3.4',
      name: 'Hall Plug',
    });
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server confirmation/i);

    rerender(
      <ProvisionModal
        {...props}
        state={discoveredState}
        commandResult={{ seq: 2, action: 'tuya:local:connect', traceparent: 'tp-connect', ok: true }}
      />
    );
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('supports manual entry when discovery finds nothing and exposes explicit optional cloud-key import', () => {
    const emptyDiscoveryCore = createMockCoreNode({
      id: 'core-1',
      name: 'Core 1',
      tuyaStatus: { ...createMockCoreNode().tuyaStatus, discoveredLan: [] },
    });
    const emptyDiscoveryState = createMockAppState({
      activeCoreId: 'core-1',
      cores: [emptyDiscoveryCore],
      tuyaStatus: emptyDiscoveryCore.tuyaStatus,
    });
    const props = baseProps(emptyDiscoveryState);
    const { rerender } = render(<ProvisionModal {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Scan LAN' }));
    rerender(
      <ProvisionModal
        {...props}
        commandResult={{ seq: 1, action: 'tuya:local:discover', traceparent: 'tp-discover', ok: true }}
      />
    );
    expect(screen.getByText(/No Tuya Local devices found on LAN/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Tuya Device ID'), { target: { value: 'manual-1' } });
    fireEvent.change(screen.getByLabelText('Local Key'), { target: { value: 'k' } });
    fireEvent.change(screen.getByLabelText('Device IP'), { target: { value: '999.1.1.1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect Local Device' }));
    expect(screen.getByText('Enter a valid IPv4 address.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Device IP'), { target: { value: '192.168.1.22' } });
    fireEvent.click(screen.getByText(/Use saved Local Key from Core inventory/i));
    expect(screen.queryByLabelText('Local Key')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Connect Local Device' }));
    expect(props.onConnectTuyaLocal).toHaveBeenCalledWith({
      coreId: 'core-1',
      deviceId: 'manual-1',
      ip: '192.168.1.22',
      version: '3.3',
      importCloudKey: true,
    });
  });
});

describe('ProvisionModal Tuya Cloud flow', () => {
  it('configures credentials through Core, then offers explicit manual Sync Devices with counts and guard limits', () => {
    const unconfigured = stateWithCore({
      tuyaStatus: {
        ...createMockCoreNode().tuyaStatus,
        cloudStatus: 'needs_credentials',
        clientIdSet: false,
      },
    });
    const props = baseProps(unconfigured);
    const { rerender } = render(<ProvisionModal {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tuya Cloud' }));

    fireEvent.click(screen.getByRole('button', { name: 'Configure Tuya Cloud' }));
    expect(screen.getByText('Access ID required.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('combobox', { name: 'Region' }));
    fireEvent.click(screen.getByRole('option', { name: 'Central Europe (eu)' }));
    fireEvent.change(screen.getByLabelText('Access ID'), { target: { value: 'cid' } });
    fireEvent.change(screen.getByLabelText('Access Secret'), { target: { value: 'csecret' } });
    fireEvent.change(screen.getByLabelText('UID (optional)'), { target: { value: 'uid-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Configure Tuya Cloud' }));
    expect(props.onConfigureTuyaCloud).toHaveBeenCalledWith({
      coreId: 'core-1',
      region: 'eu',
      clientId: 'cid',
      clientSecret: 'csecret',
      uid: 'uid-1',
    });
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server confirmation/i);

    const configuredCore = createMockCoreNode({
      id: 'core-1',
      name: 'Core 1',
      tuyaStatus: {
        ...createMockCoreNode().tuyaStatus,
        cloudStatus: 'connected',
        clientIdSet: true,
        lastSyncIso: '2026-12-31T10:00:00.000Z',
        requestUsage: {
          manualOnly: true,
          localEstimate: true,
          note: 'test',
          today: { attempts: 1, failures: 0, blocked: 0, coalesced: 0, byCategory: {} },
          budget: { dailyLimit: 10, used: 1, remaining: 9, exhausted: false },
          refreshCooldownSeconds: 5,
        },
      },
    });
    const configuredState = createMockAppState({
      activeCoreId: 'core-1',
      cores: [configuredCore],
      tuyaStatus: configuredCore.tuyaStatus,
    });
    rerender(
      <ProvisionModal
        {...props}
        state={configuredState}
        commandResult={{ seq: 1, action: 'tuya:cloud:configure', traceparent: 'tp-cloud-config', ok: true }}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/Tuya Cloud configured/i);
    expect(screen.getByText(/1 Tuya Cloud device available/i)).toBeInTheDocument();
    expect(screen.getByText(/budget 1\/10/i)).toBeInTheDocument();
    expect(props.onSyncTuyaCloud).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Sync Devices' }));
    expect(props.onSyncTuyaCloud).toHaveBeenCalledWith('core-1');
    rerender(
      <ProvisionModal
        {...props}
        state={configuredState}
        commandResult={{ seq: 2, action: 'tuya:cloud:sync', traceparent: 'tp-cloud-sync', ok: true }}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/Sync complete/i);
  });

  it('disables Sync Devices when the Cloud guard is active and surfaces server rejection errors', () => {
    const guarded = stateWithCore({
      tuyaStatus: {
        ...createMockCoreNode().tuyaStatus,
        clientIdSet: true,
        cloudStatus: 'error',
        error: 'credentials rejected',
        requestUsage: {
          manualOnly: true,
          localEstimate: true,
          note: 'test',
          exhaustedCode: 'TUYA_CLOUD_SUBSCRIPTION_EXPIRED',
          budget: { dailyLimit: 10, used: 10, remaining: 0, exhausted: true },
        },
      },
    });
    const props = baseProps(guarded);
    const { rerender } = render(<ProvisionModal {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tuya Cloud' }));
    expect(screen.getByText(/Cloud manual request guard active/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sync Devices' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Sync Devices' }));
    expect(props.onSyncTuyaCloud).not.toHaveBeenCalled();

    const ready = stateWithCore({
      tuyaStatus: { ...createMockCoreNode().tuyaStatus, clientIdSet: true, cloudStatus: 'connected' },
    });
    rerender(
      <ProvisionModal
        {...props}
        state={ready}
        commandResult={{
          seq: 1,
          action: 'tuya:cloud:sync',
          traceparent: 'tp-cloud-sync',
          ok: false,
          problem: { title: 'Cloud error', detail: 'Tuya rejected the sync.' },
        }}
      />
    );
    // Result is only shown after a pending submission; submit explicitly first.
    fireEvent.click(screen.getByRole('button', { name: 'Sync Devices' }));
    rerender(
      <ProvisionModal
        {...props}
        state={ready}
        commandResult={{
          seq: 2,
          action: 'tuya:cloud:sync',
          traceparent: 'tp-cloud-sync',
          ok: false,
          problem: { title: 'Cloud error', detail: 'Tuya rejected the sync.' },
        }}
      />
    );
    expect(screen.getByText('Tuya rejected the sync.')).toBeInTheDocument();
  });
});

describe('ProvisionModal Zigbee and MQTT flows', () => {
  it('uses Zigbee2MQTT permit join only when the adapter is online and explains offline state', () => {
    const props = baseProps();
    const { rerender } = render(<ProvisionModal {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Zigbee' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open Zigbee Join (60s)' }));
    expect(props.onStartZigbeeJoin).toHaveBeenCalledWith('core-1');
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server confirmation/i);
    rerender(
      <ProvisionModal
        {...props}
        commandResult={{ seq: 1, action: 'zigbee:permit-join', traceparent: 'tp-zigbee', ok: true }}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/Pairing window open for 60 seconds/i);

    const offlineZigbee = stateWithCore({ zigbeeOnline: false });
    rerender(<ProvisionModal {...props} state={offlineZigbee} />);
    expect(screen.getByText(/Zigbee2MQTT is not connected on Core 1/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Open Zigbee Join/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Hubs' }));
    expect(props.onOpenHardwareHub).toHaveBeenCalledTimes(1);
  });

  it('validates manual MQTT provisioning, preserves advanced fields, and only reports success after ack', () => {
    const props = baseProps();
    const { rerender } = render(<ProvisionModal {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'MQTT' }));

    fireEvent.click(screen.getByRole('button', { name: 'Add MQTT Device' }));
    expect(screen.getByText('Name min 2 characters.')).toBeInTheDocument();
    expect(props.onNotifyError).toHaveBeenCalledWith('Invalid device', 'Name min 2 characters.');

    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Hall Sensor' } });
    fireEvent.click(screen.getByRole('combobox', { name: 'Room' }));
    fireEvent.click(screen.getByRole('option', { name: 'Kitchen' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Category' }));
    fireEvent.click(screen.getByRole('option', { name: 'Sensor' }));
    fireEvent.click(screen.getByText(/Advanced MQTT topics/i));
    fireEvent.change(screen.getByPlaceholderText('Telemetry topic (optional)'), {
      target: { value: 'zigbee2mqtt/hall' },
    });
    fireEvent.change(screen.getByPlaceholderText('Command topic (optional)'), {
      target: { value: 'zigbee2mqtt/hall/set' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add MQTT Device' }));
    expect(props.onProvision).toHaveBeenCalledWith({
      name: 'Hall Sensor',
      roomId: 'room-2',
      category: 'sensors',
      protocol: 'mqtt',
      coreId: 'core-1',
      mqttTopic: 'zigbee2mqtt/hall',
      commandTopic: 'zigbee2mqtt/hall/set',
      addAsFavorite: true,
    });
    expect(screen.queryByText(/Added Hall Sensor/i)).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server confirmation/i);

    rerender(
      <ProvisionModal
        {...props}
        commandResult={{
          seq: 1,
          action: 'device:provision',
          traceparent: 'tp-provision',
          ok: true,
        }}
      />
    );
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('passes explicit power contract and level key without inventing command mapping', () => {
    const props = baseProps();
    render(<ProvisionModal {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'MQTT' }));
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Dimmer' } });
    fireEvent.click(screen.getByText(/Advanced MQTT topics/i));
    fireEvent.change(screen.getByPlaceholderText('Command topic (optional)'), {
      target: { value: 'home/dim/cmd' },
    });
    fireEvent.click(screen.getByLabelText('Enable power switch command'));
    fireEvent.change(screen.getByLabelText('Level command key'), { target: { value: 'brightness' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add MQTT Device' }));
    expect(props.onProvision).toHaveBeenCalledWith({
      name: 'Dimmer', roomId: 'room-1', category: 'switches', protocol: 'mqtt',
      coreId: 'core-1', commandTopic: 'home/dim/cmd',
      powerContract: 'state', commandMapping: { level: 'brightness' }, addAsFavorite: true,
    });
  });

  it('requires explicit confirmation and sends forceReimport for a removed Tuya Local binding', () => {
    const removedKey = JSON.stringify(['core-1', 'tuya_local', 'local', 'tl-removed']);
    const props = baseProps(stateWithCore({}, { removedDeviceKeys: [removedKey] }));
    render(<ProvisionModal {...props} />);
    fireEvent.change(screen.getByLabelText('Tuya Device ID'), { target: { value: 'tl-removed' } });
    fireEvent.change(screen.getByLabelText('Local Key'), { target: { value: 'local-key' } });
    expect(screen.getByLabelText('Confirm explicit Tuya Local reimport')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm and Connect Local Device' }));
    expect(props.onConnectTuyaLocal).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/Confirm explicit reimport/);

    fireEvent.click(screen.getByLabelText('Confirm explicit Tuya Local reimport'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and Connect Local Device' }));
    expect(props.onConnectTuyaLocal).toHaveBeenCalledWith(expect.objectContaining({
      deviceId: 'tl-removed', localKey: 'local-key', forceReimport: true,
    }));
  });

  it('handles acknowledgement timeout without reporting false success', () => {
    vi.useFakeTimers();
    const props = baseProps();
    const { rerender } = render(<ProvisionModal {...props} />);
    fireEvent.change(screen.getByLabelText('Tuya Device ID'), { target: { value: 'dev-1' } });
    fireEvent.change(screen.getByLabelText('Local Key'), { target: { value: 'key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect Local Device' }));
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server confirmation/i);
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/Timed out waiting for server confirmation/i);
    rerender(<ProvisionModal {...props} wsStatus="closed" />);
    vi.useRealTimers();
  });

  it('scopes discoveredLan to selectedCore, reports zero-result completion honestly, and forwards optional scan options', () => {
    const core1 = createMockCoreNode({
      id: 'core-1',
      name: 'Core One',
      tuyaStatus: {
        ...createMockCoreNode().tuyaStatus,
        discoveredLan: [{ id: 'lan-c1', ip: '10.10.1.50', version: '3.3' }],
        discoveryDiagnostics: {
          subnets: ['10.10.1.0/24'],
          partialErrors: [],
          portDiagnostics: [{ port: 6667, bound: true, errorCode: null }],
        },
      },
    });
    const core2 = createMockCoreNode({
      id: 'core-2',
      name: 'Core Two',
      tuyaStatus: {
        ...createMockCoreNode().tuyaStatus,
        discoveredLan: [],
        discoveryDiagnostics: {
          subnets: ['192.168.10.0/24'],
          partialErrors: [],
          portDiagnostics: [{ port: 6667, bound: true, errorCode: null }],
        },
      },
    });
    const state = createMockAppState({
      activeCoreId: 'core-1',
      cores: [core1, core2],
      tuyaStatus: core1.tuyaStatus,
    });
    const props = baseProps(state);
    const { rerender } = render(<ProvisionModal {...props} />);

    // Open Scan options and pass explicit subnet + opt-in forceScan
    fireEvent.click(screen.getByText(/Scan options/i));
    fireEvent.change(screen.getByLabelText('Subnet override (optional)'), {
      target: { value: '10.10.1.0/24' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /TCP 6668 probe/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Scan LAN' }));
    expect(props.onDiscoverTuyaLocal).toHaveBeenCalledWith('core-1', {
      subnet: '10.10.1.0/24',
      forceScan: true,
    });

    // Switch to Core Two: must NOT leak Core One's lan-c1 candidate and must report 0 devices cleanly.
    fireEvent.click(screen.getByRole('combobox', { name: 'Core' }));
    fireEvent.click(screen.getByRole('option', { name: 'Core Two' }));
    fireEvent.click(screen.getByRole('button', { name: 'Scan LAN' }));
    rerender(
      <ProvisionModal
        {...props}
        commandResult={{ seq: 1, ok: true, action: 'tuya:local:discover', traceparent: 'tp-discover' }}
      />
    );
    expect(screen.queryByText('Tuya Device (lan-c1)')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Scan complete: 0 devices found.');
    expect(screen.getByText(/Scanned subnets: 192\.168\.10\.0\/24/)).toBeInTheDocument();
  });

  it('matches discovered Tuya Local IDs against Core Cloud inventory for name and saved Local Key default', () => {
    const core = createMockCoreNode({
      id: 'core-1',
      name: 'Core 1',
      tuyaStatus: {
        ...createMockCoreNode().tuyaStatus,
        clientIdSet: true,
        discoveredLan: [{ id: 'a36d8e212f67a0ea2dbgnl', ip: '10.10.1.88', version: '3.3' }],
      },
    });
    const state = createMockAppState({
      activeCoreId: 'core-1',
      cores: [core],
      tuyaStatus: core.tuyaStatus,
      devices: [
        {
          id: 'cloud-ir-1',
          name: 'IR AC Rumah',
          roomId: 'room-1',
          category: 'climate',
          protocol: 'tuya_cloud',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: '2027-01-01T19:00:00Z',
          tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
          tuyaMode: 'cloud',
          coreId: 'core-1',
        },
      ],
    });
    const props = baseProps(state);
    const { rerender } = render(<ProvisionModal {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Scan LAN' }));
    rerender(
      <ProvisionModal
        {...props}
        commandResult={{ seq: 1, action: 'tuya:local:discover', traceparent: 'tp-discover', ok: true }}
      />
    );
    expect(screen.getByText('IR AC Rumah')).toBeInTheDocument();
    expect(screen.getByText('Saved key')).toBeInTheDocument();
    fireEvent.click(screen.getByText('IR AC Rumah').closest('button')!);
    expect(screen.getByLabelText('Local device name')).toHaveValue('IR AC Rumah');
    expect(screen.getByRole('checkbox', { name: /Use saved Local Key from Core inventory/i })).toBeChecked();
  });

  it('scopes Saved Local Key matching strictly to the selected Core', () => {
    const core1 = createMockCoreNode({
      id: 'core-1',
      name: 'Core One',
      tuyaStatus: {
        ...createMockCoreNode().tuyaStatus,
        clientIdSet: true,
        discoveredLan: [],
      },
    });
    const core2 = createMockCoreNode({
      id: 'core-2',
      name: 'Core Two',
      tuyaStatus: {
        ...createMockCoreNode().tuyaStatus,
        clientIdSet: true,
        discoveredLan: [{ id: 'a36d8e212f67a0ea2dbgnl', ip: '10.10.1.88', version: '3.3' }],
      },
    });
    const state = createMockAppState({
      activeCoreId: 'core-2',
      cores: [core1, core2],
      tuyaStatus: core2.tuyaStatus,
      devices: [
        {
          id: 'cloud-ir-core1',
          name: 'IR AC Rumah',
          roomId: 'room-1',
          category: 'climate',
          protocol: 'tuya_cloud',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: '2027-01-01T19:00:00Z',
          tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
          tuyaMode: 'cloud',
          coreId: 'core-1',
        },
        {
          id: 'cloud-ir-unscoped',
          name: 'Legacy Unscoped IR',
          roomId: 'room-1',
          category: 'climate',
          protocol: 'tuya_cloud',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: '2027-01-01T19:00:00Z',
          tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
          tuyaMode: 'cloud',
        },
      ],
    });
    const props = baseProps(state);
    const { rerender } = render(<ProvisionModal {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Scan LAN' }));
    rerender(
      <ProvisionModal
        {...props}
        commandResult={{ seq: 1, action: 'tuya:local:discover', traceparent: 'tp-discover', ok: true }}
      />
    );
    expect(screen.getByText('Tuya Device (2dbgnl)')).toBeInTheDocument();
    expect(screen.queryByText('IR AC Rumah')).toBeNull();
    expect(screen.queryByText('Legacy Unscoped IR')).toBeNull();
    expect(screen.queryByText('Saved key')).toBeNull();
  });

  it('disables header X and footer Close while pending (F01) and clears stale candidate state on switch or Core change (F02)', () => {
    const core1 = createMockCoreNode({
      id: 'core-1',
      name: 'Core One',
      tuyaStatus: {
        ...createMockCoreNode().tuyaStatus,
        clientIdSet: true,
        discoveredLan: [
          { id: 'a36d8e212f67a0ea2dbgnl', ip: '10.10.1.88', version: '3.3' },
          { id: '', ip: '10.10.1.99', version: '3.4', identityConfidence: 'open_port_only_unverified' },
        ],
      },
    });
    const core2 = createMockCoreNode({
      id: 'core-2',
      name: 'Core Two',
      tuyaStatus: {
        ...createMockCoreNode().tuyaStatus,
        clientIdSet: false,
        discoveredLan: [],
      },
    });
    const state = createMockAppState({
      activeCoreId: 'core-1',
      cores: [core1, core2],
      tuyaStatus: core1.tuyaStatus,
      devices: [
        {
          id: 'cloud-ir-core1',
          name: 'IR AC Rumah',
          roomId: 'room-1',
          category: 'climate',
          protocol: 'tuya_cloud',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: '2027-01-01T19:00:00Z',
          tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
          tuyaMode: 'cloud',
          coreId: 'core-1',
        },
      ],
    });
    const props = baseProps(state);
    const { rerender } = render(<ProvisionModal {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Scan LAN' }));

    // F01: Both header X and footer Close are disabled while scan/mutation is pending
    const closeButtons = screen.getAllByRole('button', { name: 'Close' });
    expect(closeButtons).toHaveLength(2);
    for (const btn of closeButtons) {
      expect(btn).toBeDisabled();
      fireEvent.click(btn);
    }
    expect(props.onClose).not.toHaveBeenCalled();

    rerender(
      <ProvisionModal
        {...props}
        commandResult={{ seq: 1, action: 'tuya:local:discover', traceparent: 'tp-discover', ok: true }}
      />
    );

    // Select matched candidate -> auto-fills ID, IP, name, and Saved key
    fireEvent.click(screen.getByText('IR AC Rumah').closest('button')!);
    expect(screen.getByLabelText('Tuya Device ID')).toHaveValue('a36d8e212f67a0ea2dbgnl');
    expect(screen.getByLabelText('Local device name')).toHaveValue('IR AC Rumah');
    expect(screen.getByRole('checkbox', { name: /Use saved Local Key from Core inventory/i })).toBeChecked();

    // Switch to ID-less candidate -> clears stale ID, auto-filled name, and auto-set Saved key
    fireEvent.click(screen.getByText('10.10.1.99 (TCP 6668 open)').closest('button')!);
    expect(screen.getByLabelText('Tuya Device ID')).toHaveValue('');
    expect(screen.getByLabelText('Device IP')).toHaveValue('10.10.1.99');
    expect(screen.getByLabelText('Local device name')).toHaveValue('');
    expect(screen.getByRole('checkbox', { name: /Use saved Local Key from Core inventory/i })).not.toBeChecked();

    // Intentional user name is preserved when switching candidates, but Core switch clears candidate ID/IP
    fireEvent.change(screen.getByLabelText('Local device name'), { target: { value: 'Custom Name' } });
    fireEvent.click(screen.getByText('IR AC Rumah').closest('button')!);
    expect(screen.getByLabelText('Local device name')).toHaveValue('Custom Name');
    expect(screen.getByLabelText('Tuya Device ID')).toHaveValue('a36d8e212f67a0ea2dbgnl');

    fireEvent.click(screen.getByRole('combobox', { name: 'Core' }));
    fireEvent.click(screen.getByRole('option', { name: 'Core Two' }));
    expect(screen.getByLabelText('Tuya Device ID')).toHaveValue('');
    expect(screen.getByLabelText('Device IP')).toHaveValue('');
    expect(screen.getByLabelText('Local device name')).toHaveValue('Custom Name');
  });
});
