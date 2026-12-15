// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MqttConnectModal } from '../../../../../src/components/modals/MqttConnectModal';

describe('src/components/modals/MqttConnectModal', () => {
  it('validates broker URL, toggles password visibility, and submits configuration', () => {
    const onClose = vi.fn();
    const onConfigureCloud = vi.fn();
    const onNotifyError = vi.fn();

    const { rerender } = render(
      <MqttConnectModal
        open={false}
        onClose={onClose}
        onConfigureCloud={onConfigureCloud}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(
      <MqttConnectModal
        open={true}
        onClose={onClose}
        onConfigureCloud={onConfigureCloud}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.getByText(/unconfigured · RuangKit Cloud/)).toBeInTheDocument();

    rerender(
      <MqttConnectModal
        open={true}
        cloudMqtt={{
          status: 'error',
          brokerUrl: '',
          usernameSet: false,
          clientGroup: '',
          useSharedSub: false,
          connectedCoreKeys: ['k1'],
          messageCount: 0,
          error: 'Broker auth failed',
        }}
        onClose={onClose}
        onConfigureCloud={onConfigureCloud}
        onNotifyError={onNotifyError}
      />
    );

    expect(screen.getByText('Online Cores: 1')).toBeInTheDocument();
    expect(screen.getByText('Broker auth failed')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'A' });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Empty URL validation
    const form = screen.getByRole('button', { name: 'Save Cloud Broker' }).closest('form')!;
    fireEvent.submit(form);
    expect(screen.getByText('Cloud Broker URL required.')).toBeInTheDocument();
    expect(onNotifyError).toHaveBeenCalledWith('Invalid Broker', 'Cloud Broker URL required.');

    // Invalid protocol validation
    const urlInput = screen.getByLabelText('Cloud Broker URL');
    fireEvent.change(urlInput, { target: { value: 'http://invalid' } });
    fireEvent.submit(form);
    expect(screen.getByText('Use mqtts://, mqtt://, wss://, or ws:// URL.')).toBeInTheDocument();

    // Password reveal toggle & valid submission with optional fields
    const passInput = screen.getByLabelText('Password');
    expect(passInput).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(passInput).toHaveAttribute('type', 'text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));

    fireEvent.change(urlInput, { target: { value: 'mqtts://broker.emqx.io:8883' } });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(passInput, { target: { value: 'secret' } });
    fireEvent.change(screen.getByLabelText('$share Group'), { target: { value: 'grp-1' } });
    fireEvent.click(screen.getByLabelText('MQTT 5.0 Shared Subscription'));
    fireEvent.submit(form);

    expect(onConfigureCloud).toHaveBeenCalledWith({
      brokerUrl: 'mqtts://broker.emqx.io:8883',
      username: 'alice',
      password: 'secret',
      clientGroup: 'grp-1',
      useSharedSub: true,
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    // Submit with blank optional user/pass/group
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('$share Group'), { target: { value: '' } });
    fireEvent.submit(form);
    expect(onConfigureCloud).toHaveBeenLastCalledWith({
      brokerUrl: 'mqtts://broker.emqx.io:8883',
      username: undefined,
      password: undefined,
      clientGroup: 'ruangkit-cloud',
      useSharedSub: true,
    });
  });
});
