// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { MqttConnectModal } from '../../../src/features/hardware/MqttConnectModal.tsx';
import { COMMAND_PENDING_TIMEOUT_MS } from '../../../src/features/hardware/types.ts';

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

    // Invalid URL validation
    const urlInput = screen.getByLabelText('Cloud Broker URL');
    fireEvent.change(urlInput, { target: { value: 'http://invalid' } });
    fireEvent.submit(form);
    expect(screen.getByText(/Use mqtts:\/\/ or wss:\/\//)).toBeInTheDocument();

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
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent(/Saving broker settings/i);

    // Resolve the first pending submit so the form can submit again.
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
        commandResult={{
          seq: 1,
          action: 'cloud-mqtt:configure',
          traceparent: '',
          ok: true,
        }}
        onClose={onClose}
        onConfigureCloud={onConfigureCloud}
        onNotifyError={onNotifyError}
      />
    );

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

  it('shows propagation warning only for the matching broker command acknowledgement', () => {
    const onClose = vi.fn();
    const onConfigureCloud = vi.fn().mockReturnValue('tp-mqtt-warn-1');
    const cloudMqtt = {
      status: 'disconnected' as const,
      brokerUrl: 'mqtts://broker.emqx.io:8883',
      usernameSet: false,
      clientGroup: 'ruangkit-cloud',
      useSharedSub: true,
      connectedCoreKeys: [],
      messageCount: 0,
    };
    const { rerender } = render(
      <MqttConnectModal
        open
        cloudMqtt={cloudMqtt}
        activityLogs={[]}
        onClose={onClose}
        onConfigureCloud={onConfigureCloud}
        onNotifyError={vi.fn()}
      />
    );
    fireEvent.submit(screen.getByRole('button', { name: 'Save Cloud Broker' }).closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server response/i);
    expect(onClose).not.toHaveBeenCalled();

    const yellowLog = {
      id: 'log-warn-1',
      timestamp: new Date().toISOString(),
      deviceOrPlace: 'Cloud MQTT Broker',
      roomName: 'System',
      source: 'Admin',
      sourceDetail: 'mqtts://broker.emqx.io:8883',
      statusLabel: 'Configured (1 Core sync failed)',
      badgeTone: 'yellow' as const,
      traceparent: 'tp-mqtt-warn-1',
    };

    // Unrelated activity must not resolve a pending broker submit.
    rerender(
      <MqttConnectModal
        open
        cloudMqtt={cloudMqtt}
        activityLogs={[{ ...yellowLog, id: 'log-unrelated', traceparent: 'tp-other' }]}
        onClose={onClose}
        onConfigureCloud={onConfigureCloud}
        onNotifyError={vi.fn()}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server response/i);

    rerender(
      <MqttConnectModal
        open
        cloudMqtt={cloudMqtt}
        activityLogs={[yellowLog]}
        commandResult={{
          seq: 1,
          action: 'cloud-mqtt:configure',
          traceparent: 'tp-mqtt-warn-1',
          ok: true,
        }}
        onClose={onClose}
        onConfigureCloud={onConfigureCloud}
        onNotifyError={vi.fn()}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/1 Core sync failed/i);
    expect(screen.getByRole('status')).toHaveTextContent(/some Cores failed to sync/i);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores unrelated activity and keeps pending/result across broker settings updates', () => {
    const onConfigureCloud = vi.fn().mockReturnValue('tp-mqtt-a');
    const cloudMqtt = {
      status: 'disconnected' as const,
      brokerUrl: 'mqtts://broker.emqx.io:8883',
      usernameSet: false,
      clientGroup: 'ruangkit-cloud',
      useSharedSub: true,
      connectedCoreKeys: [],
      messageCount: 0,
    };
    const unrelatedLog = {
      id: 'log-unrelated',
      timestamp: new Date().toISOString(),
      deviceOrPlace: 'Cloud MQTT Broker',
      roomName: 'System',
      source: 'Admin',
      sourceDetail: 'mqtts://other.example.com:8883',
      statusLabel: 'Broker Error',
      badgeTone: 'red' as const,
      traceparent: 'tp-unrelated',
    };
    const { rerender } = render(
      <MqttConnectModal
        open
        cloudMqtt={cloudMqtt}
        activityLogs={[]}
        onClose={vi.fn()}
        onConfigureCloud={onConfigureCloud}
        onNotifyError={vi.fn()}
      />
    );
    fireEvent.submit(screen.getByRole('button', { name: 'Save Cloud Broker' }).closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server response/i);

    rerender(
      <MqttConnectModal
        open
        cloudMqtt={{ ...cloudMqtt, brokerUrl: 'mqtts://changed.example.com:8883' }}
        activityLogs={[unrelatedLog]}
        onClose={vi.fn()}
        onConfigureCloud={onConfigureCloud}
        onNotifyError={vi.fn()}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server response/i);
    expect(screen.queryByText('Broker Error')).toBeNull();

    rerender(
      <MqttConnectModal
        open
        cloudMqtt={{ ...cloudMqtt, brokerUrl: 'mqtts://changed.example.com:8883' }}
        activityLogs={[
          {
            ...unrelatedLog,
            id: 'log-ok',
            traceparent: 'tp-mqtt-a',
            statusLabel: 'Configured',
            badgeTone: 'green',
          },
        ]}
        commandResult={{
          seq: 1,
          action: 'cloud-mqtt:configure',
          traceparent: 'tp-mqtt-a',
          ok: true,
        }}
        onClose={vi.fn()}
        onConfigureCloud={onConfigureCloud}
        onNotifyError={vi.fn()}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/Settings saved/i);

    rerender(
      <MqttConnectModal
        open
        cloudMqtt={{
          ...cloudMqtt,
          brokerUrl: 'mqtts://third.example.com:8883',
          clientGroup: 'third-group',
          useSharedSub: false,
        }}
        activityLogs={[
          {
            ...unrelatedLog,
            id: 'log-related',
            traceparent: 'tp-mqtt-a',
            statusLabel: 'Configured',
            badgeTone: 'green',
          },
        ]}
        commandResult={{
          seq: 1,
          action: 'cloud-mqtt:configure',
          traceparent: 'tp-mqtt-a',
          ok: true,
        }}
        onClose={vi.fn()}
        onConfigureCloud={onConfigureCloud}
        onNotifyError={vi.fn()}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/Settings saved/i);
    expect(screen.queryByRole('status')).not.toHaveTextContent(/Waiting for server response/i);
  });

  it('bounds pending submits with timeout, retry, disconnect, and server rejection feedback', () => {
    vi.useFakeTimers();
    const onConfigureCloud = vi
      .fn()
      .mockReturnValueOnce('tp-mqtt-1')
      .mockReturnValueOnce('tp-mqtt-2')
      .mockReturnValueOnce('tp-mqtt-3');
    const baseProps = {
      open: true,
      cloudMqtt: {
        status: 'unconfigured' as const,
        brokerUrl: '',
        usernameSet: false,
        clientGroup: 'ruangkit-cloud',
        useSharedSub: true,
        connectedCoreKeys: [],
        messageCount: 0,
      },
      onClose: vi.fn(),
      onConfigureCloud,
      onNotifyError: vi.fn(),
    };
    const { rerender } = render(<MqttConnectModal {...baseProps} wsStatus="open" />);
    fireEvent.change(screen.getByLabelText('Cloud Broker URL'), {
      target: { value: 'mqtts://broker.emqx.io:8883' },
    });
    fireEvent.submit(screen.getByRole('button', { name: 'Save Cloud Broker' }).closest('form')!);
    expect(onConfigureCloud).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server response/i);

    act(() => {
      vi.advanceTimersByTime(COMMAND_PENDING_TIMEOUT_MS);
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/timed out/i);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onConfigureCloud).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server response/i);

    rerender(<MqttConnectModal {...baseProps} wsStatus="closed" />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Connection lost/i);

    rerender(<MqttConnectModal {...baseProps} wsStatus="open" />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onConfigureCloud).toHaveBeenCalledTimes(3);
    rerender(
      <MqttConnectModal
        {...baseProps}
        wsStatus="open"
        commandResult={{
          seq: 1,
          action: 'cloud-mqtt:configure',
          traceparent: 'tp-mqtt-3',
          ok: false,
          problem: {
            type: 'https://ruangkit.io/problems/validation-error',
            title: 'Validation',
            status: 422,
            detail: 'Broker URL rejected by server.',
          },
        }}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Broker URL rejected by server.');
    vi.useRealTimers();
  });

  it('warns and requires explicit confirmation before sending credentials over cleartext MQTT', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const onConfigureCloud = vi.fn();
    render(
      <MqttConnectModal
        open
        onClose={vi.fn()}
        onConfigureCloud={onConfigureCloud}
        onNotifyError={vi.fn()}
      />
    );
    fireEvent.change(screen.getByLabelText('Cloud Broker URL'), { target: { value: 'mqtt://broker.local:1883' } });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } });
    expect(screen.getByRole('note')).toHaveTextContent('not encrypted');
    fireEvent.submit(screen.getByRole('button', { name: 'Save Cloud Broker' }).closest('form')!);
    expect(confirm).toHaveBeenCalled();
    expect(onConfigureCloud).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.submit(screen.getByRole('button', { name: 'Save Cloud Broker' }).closest('form')!);
    expect(onConfigureCloud).toHaveBeenCalledWith(expect.objectContaining({
      brokerUrl: 'mqtt://broker.local:1883',
      username: 'alice',
      password: 'secret',
    }));
  });

  it('rejects broker URLs that embed credentials or use an unsupported protocol', () => {
    const onConfigureCloud = vi.fn();
    render(
      <MqttConnectModal
        open
        onClose={vi.fn()}
        onConfigureCloud={onConfigureCloud}
        onNotifyError={vi.fn()}
      />
    );
    const input = screen.getByLabelText('Cloud Broker URL');
    const form = screen.getByRole('button', { name: 'Save Cloud Broker' }).closest('form')!;
    fireEvent.change(input, { target: { value: 'mqtts://alice:secret@broker.local' } });
    fireEvent.submit(form);
    expect(screen.getByText('Enter broker credentials in the username and password fields.')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'ftp://broker.local' } });
    fireEvent.submit(form);
    expect(screen.getByText(/Use mqtts:\/\/ or wss:\/\//)).toBeInTheDocument();
    expect(onConfigureCloud).not.toHaveBeenCalled();
  });
});
