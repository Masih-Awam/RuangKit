// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import type { CloudMqttBrokerState } from '@ruangkit/contracts';
import { CoreConnectModal } from '../../../src/features/hardware/CoreConnectModal.tsx';
import { createMockCoreNode } from '../../fixtures/mockAppState.ts';

const connectedBroker: CloudMqttBrokerState = {
  status: 'connected',
  brokerUrl: 'mqtts://broker.example.com:8883',
  usernameSet: true,
  clientGroup: 'ruangkit-cloud',
  useSharedSub: true,
  connectedCoreKeys: ['rkc-cloud-01'],
  messageCount: 4,
};

const unconfiguredBroker: CloudMqttBrokerState = {
  status: 'unconfigured',
  brokerUrl: '',
  usernameSet: false,
  clientGroup: 'ruangkit-cloud',
  useSharedSub: true,
  connectedCoreKeys: [],
  messageCount: 0,
};

function renderAdd(overrides: Partial<ComponentProps<typeof CoreConnectModal>> = {}) {
  const props: ComponentProps<typeof CoreConnectModal> = {
    open: true,
    mode: 'add',
    canRemove: false,
    onClose: vi.fn(),
    onAdd: vi.fn().mockReturnValue('tp-add'),
    onConfigure: vi.fn(),
    onSync: vi.fn(),
    onRemove: vi.fn(),
    onNotifyError: vi.fn(),
    ...overrides,
  };
  return { ...render(<CoreConnectModal {...props} />), props };
}

describe('CoreConnectModal transport-aware form', () => {
  it('defaults to authoritative Direct HTTP(S) fields and hides Core Key', () => {
    const { props } = renderAdd({
      cloudMqtt: connectedBroker,
      onOpenMqttConnect: vi.fn(),
    });

    expect(screen.getByRole('button', { name: 'Direct HTTP(S)' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByText('Direct HTTP(S) · URL + Bearer Token')).toBeInTheDocument();
    expect(screen.queryByText(/Direct Core management/i)).toBeNull();
    expect(screen.getByLabelText('Name')).toBeInTheDocument();
    expect(screen.getByLabelText('Domain URL')).toBeInTheDocument();
    expect(screen.getByLabelText('Bearer Token')).toBeInTheDocument();
    expect(screen.queryByLabelText('Core Key')).toBeNull();
    expect(screen.queryByLabelText('Core Key (optional)')).toBeNull();
    expect(screen.getByText('ruangkit-core env get --reveal CORE_AUTH_TOKEN')).toBeInTheDocument();
    expect(screen.queryByText(/CLOUD_MQTT_CORE_KEY/)).toBeNull();
    expect(screen.queryByText('Cloud Broker')).toBeNull();

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Direct Core' } });
    fireEvent.change(screen.getByLabelText('Domain URL'), {
      target: { value: 'https://direct.example.com' },
    });
    fireEvent.change(screen.getByLabelText('Bearer Token'), { target: { value: 'rkc_direct' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Add Core' }).closest('form')!);

    const payload = vi.mocked(props.onAdd).mock.calls[0][0];
    expect(payload).toEqual({
      name: 'Direct Core',
      transportMode: 'http',
      url: 'https://direct.example.com',
      token: 'rkc_direct',
    });
    expect(payload).not.toHaveProperty('coreKey');
  });

  it('requires Core Key for Cloud MQTT, shows broker prerequisite, and omits stale hidden URL/token', () => {
    const onOpenMqttConnect = vi.fn();
    const { props } = renderAdd({
      cloudMqtt: unconfiguredBroker,
      onOpenMqttConnect,
    });

    // Type direct values first, then explicitly switch to Cloud MQTT.
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Cloud Core' } });
    fireEvent.change(screen.getByLabelText('Domain URL'), {
      target: { value: 'https://stale.example.com' },
    });
    fireEvent.change(screen.getByLabelText('Bearer Token'), { target: { value: 'stale-token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cloud MQTT' }));

    expect(screen.getByRole('button', { name: 'Cloud MQTT' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByText('Cloud MQTT · Core Key + Cloud Broker')).toBeInTheDocument();
    expect(screen.getByLabelText('Core Key')).toBeInTheDocument();
    expect(screen.queryByLabelText('Domain URL')).toBeNull();
    expect(screen.queryByLabelText('Bearer Token')).toBeNull();
    expect(screen.getByText('ruangkit-core env get --reveal CLOUD_MQTT_CORE_KEY')).toBeInTheDocument();
    expect(screen.queryByText(/CORE_AUTH_TOKEN/)).toBeNull();
    expect(screen.getByText('Not configured · unconfigured')).toBeInTheDocument();
    expect(
      screen.getByText('Configure and connect a Cloud Broker before this Core can come online.')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Configure Cloud Broker' }));
    expect(onOpenMqttConnect).toHaveBeenCalledTimes(1);

    fireEvent.submit(screen.getByRole('button', { name: 'Add Core' }).closest('form')!);
    expect(screen.getByText('Core Key required for Cloud MQTT mode.')).toBeInTheDocument();
    expect(props.onAdd).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Core Key'), { target: { value: 'x' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Add Core' }).closest('form')!);
    expect(screen.getByText('Core Key must be 3-48 chars [a-zA-Z0-9_-].')).toBeInTheDocument();
    expect(props.onAdd).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Core Key'), { target: { value: 'rkc-cloud-01' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Add Core' }).closest('form')!);

    const payload = vi.mocked(props.onAdd).mock.calls[0][0];
    expect(payload).toEqual({
      name: 'Cloud Core',
      transportMode: 'cloud-mqtt',
      coreKey: 'rkc-cloud-01',
    });
    expect(payload).not.toHaveProperty('url');
    expect(payload).not.toHaveProperty('token');
  });

  it('never infers HTTP or Hybrid from a typed Core Key and omits stale key when switching back', () => {
    const { props } = renderAdd();

    fireEvent.click(screen.getByRole('button', { name: 'Cloud MQTT' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Switch Core' } });
    fireEvent.change(screen.getByLabelText('Core Key'), { target: { value: 'rkc-stale-key' } });

    fireEvent.click(screen.getByRole('button', { name: 'Direct HTTP(S)' }));
    expect(screen.getByRole('button', { name: 'Direct HTTP(S)' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.queryByLabelText('Core Key')).toBeNull();

    fireEvent.change(screen.getByLabelText('Domain URL'), {
      target: { value: 'https://switch.example.com' },
    });
    fireEvent.change(screen.getByLabelText('Bearer Token'), { target: { value: 'rkc_switch' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Add Core' }).closest('form')!);

    const payload = vi.mocked(props.onAdd).mock.calls[0][0];
    expect(payload).toEqual({
      name: 'Switch Core',
      transportMode: 'http',
      url: 'https://switch.example.com',
      token: 'rkc_switch',
    });
    expect(payload).not.toHaveProperty('coreKey');
  });

  it('requires Core Key, URL, and token for Hybrid and includes all relevant fields', () => {
    const { props } = renderAdd({
      cloudMqtt: connectedBroker,
      onOpenMqttConnect: vi.fn(),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Hybrid' }));
    expect(screen.getByText('Hybrid · URL, token, and Core Key')).toBeInTheDocument();
    expect(screen.getByText('mqtts://broker.example.com:8883 · connected')).toBeInTheDocument();
    expect(screen.queryByText(/before this Core can come online/i)).toBeNull();
    expect(screen.getByText('ruangkit-core env get --reveal CLOUD_MQTT_CORE_KEY')).toBeInTheDocument();
    expect(screen.getByText('ruangkit-core env get --reveal CORE_AUTH_TOKEN')).toBeInTheDocument();
    expect(screen.getByLabelText('Core Key')).toBeInTheDocument();
    expect(screen.getByLabelText('Domain URL')).toBeInTheDocument();
    expect(screen.getByLabelText('Bearer Token')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Hybrid Core' } });
    const form = screen.getByRole('button', { name: 'Add Core' }).closest('form')!;
    fireEvent.submit(form);
    expect(screen.getByText('Core Key required for hybrid mode.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Core Key'), { target: { value: 'rkc-hybrid-01' } });
    fireEvent.submit(form);
    expect(screen.getByText('Core Domain URL required.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Domain URL'), {
      target: { value: 'https://hybrid.example.com' },
    });
    fireEvent.submit(form);
    expect(screen.getByText('Bearer token required for Core Domain URL.')).toBeInTheDocument();
    expect(props.onAdd).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Bearer Token'), { target: { value: 'rkc_hybrid' } });
    fireEvent.submit(form);
    expect(props.onAdd).toHaveBeenCalledWith({
      name: 'Hybrid Core',
      transportMode: 'hybrid',
      coreKey: 'rkc-hybrid-01',
      url: 'https://hybrid.example.com',
      token: 'rkc_hybrid',
    });
  });

  it('keeps edit transports immutable and renders only fields relevant to each Core', () => {
    const onConfigure = vi.fn().mockReturnValue('tp-edit');
    const onSync = vi.fn();
    const baseProps: ComponentProps<typeof CoreConnectModal> = {
      open: true,
      mode: 'edit',
      canRemove: true,
      onClose: vi.fn(),
      onAdd: vi.fn(),
      onConfigure,
      onSync,
      onRemove: vi.fn(),
      onNotifyError: vi.fn(),
    };

    // Direct HTTP(S): hides Core Key, pre-fills URL, keeps saved token when blank.
    const coreHttp = createMockCoreNode({
      id: 'core-http',
      name: 'HTTP Core',
      transportMode: 'http',
      coreKey: 'rkc-hidden-http-key',
      urlSet: true,
      urlDisplay: 'https://http.example.com',
      tokenSet: true,
      status: 'connected',
    });
    const { rerender } = render(<CoreConnectModal {...baseProps} coreNode={coreHttp} />);
    expect(screen.queryByRole('group', { name: 'Core transport mode' })).toBeNull();
    expect(screen.queryByLabelText('Core Key')).toBeNull();
    expect(screen.getByText('ruangkit-core env get --reveal CORE_AUTH_TOKEN')).toBeInTheDocument();
    expect(screen.queryByText(/CLOUD_MQTT_CORE_KEY/)).toBeNull();
    expect(screen.getByLabelText('Domain URL')).toHaveValue('https://http.example.com');
    expect(screen.getByLabelText('Bearer Token')).toHaveAttribute(
      'placeholder',
      '•••••• (keep existing)'
    );
    fireEvent.submit(screen.getByRole('button', { name: 'Save Core' }).closest('form')!);
    const httpPayload = onConfigure.mock.calls[0][0];
    expect(httpPayload).toEqual({
      coreId: 'core-http',
      name: 'HTTP Core',
      transportMode: 'http',
      url: 'https://http.example.com',
    });
    expect(httpPayload).not.toHaveProperty('token');
    expect(httpPayload).not.toHaveProperty('coreKey');

    // Cloud MQTT: shows Core Key only, validates it, and omits URL/token from payload.
    const coreCloud = createMockCoreNode({
      id: 'core-cloud',
      name: 'Cloud Core',
      transportMode: 'cloud-mqtt',
      coreKey: 'rkc-cloud-01',
      urlSet: false,
      urlDisplay: undefined,
      tokenSet: false,
      status: 'disconnected',
    });
    rerender(
      <CoreConnectModal
        {...baseProps}
        coreNode={coreCloud}
        cloudMqtt={unconfiguredBroker}
      />
    );
    expect(screen.queryByRole('group', { name: 'Core transport mode' })).toBeNull();
    expect(screen.getByLabelText('Core Key')).toHaveValue('rkc-cloud-01');
    expect(screen.queryByLabelText('Domain URL')).toBeNull();
    expect(screen.queryByLabelText('Bearer Token')).toBeNull();
    expect(screen.getByText('Not configured · unconfigured')).toBeInTheDocument();
    expect(screen.getByText('ruangkit-core env get --reveal CLOUD_MQTT_CORE_KEY')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Core Key'), { target: { value: '' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Save Core' }).closest('form')!);
    expect(screen.getByText('Core Key required for Cloud MQTT mode.')).toBeInTheDocument();
    expect(onConfigure).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText('Core Key'), { target: { value: 'rkc-cloud-02' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Save Core' }).closest('form')!);
    const cloudPayload = onConfigure.mock.calls[1][0];
    expect(cloudPayload).toEqual({
      coreId: 'core-cloud',
      name: 'Cloud Core',
      transportMode: 'cloud-mqtt',
      coreKey: 'rkc-cloud-02',
    });
    expect(cloudPayload).not.toHaveProperty('url');
    expect(cloudPayload).not.toHaveProperty('token');

    // Hybrid: shows all relevant fields, prefilled identity/URL, blank token preserved.
    const coreHybrid = createMockCoreNode({
      id: 'core-hybrid',
      name: 'Hybrid Core',
      transportMode: 'hybrid',
      coreKey: 'rkc-hybrid-01',
      urlSet: true,
      urlDisplay: 'https://hybrid.example.com',
      tokenSet: true,
      status: 'connected',
    });
    rerender(
      <CoreConnectModal
        {...baseProps}
        coreNode={coreHybrid}
        cloudMqtt={connectedBroker}
      />
    );
    expect(screen.getByLabelText('Core Key')).toHaveValue('rkc-hybrid-01');
    expect(screen.getByLabelText('Domain URL')).toHaveValue('https://hybrid.example.com');
    expect(screen.getByLabelText('Bearer Token')).toHaveValue('');
    expect(screen.getByText('mqtts://broker.example.com:8883 · connected')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Sync/i }));
    expect(onSync).toHaveBeenCalledWith('core-hybrid');

    fireEvent.submit(screen.getByRole('button', { name: 'Save Core' }).closest('form')!);
    const hybridPayload = onConfigure.mock.calls[2][0];
    expect(hybridPayload).toEqual({
      coreId: 'core-hybrid',
      name: 'Hybrid Core',
      transportMode: 'hybrid',
      url: 'https://hybrid.example.com',
      coreKey: 'rkc-hybrid-01',
    });
    expect(hybridPayload).not.toHaveProperty('token');
  });
});
