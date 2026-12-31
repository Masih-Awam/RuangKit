// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { CoreConnectModal } from '../../../src/features/hardware/CoreConnectModal.tsx';
import { createMockCoreNode } from '../../fixtures/mockAppState.ts';
import { COMMAND_PENDING_TIMEOUT_MS } from '../../../src/features/hardware/types.ts';

describe('src/components/modals/CoreConnectModal', () => {
  it('handles add mode validation, token reveal, Escape key, and submission', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const onClose = vi.fn();
    const onAdd = vi.fn();
    const onConfigure = vi.fn();
    const onSync = vi.fn();
    const onRemove = vi.fn();
    const onNotifyError = vi.fn();

    const { rerender } = render(
      <CoreConnectModal
        open={false}
        mode="add"
        canRemove={false}
        onClose={onClose}
        onAdd={onAdd}
        onConfigure={onConfigure}
        onSync={onSync}
        onRemove={onRemove}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(
      <CoreConnectModal
        open={true}
        mode="add"
        canRemove={false}
        onClose={onClose}
        onAdd={onAdd}
        onConfigure={onConfigure}
        onSync={onSync}
        onRemove={onRemove}
        onNotifyError={onNotifyError}
      />
    );

    // Non-Escape key does nothing, Escape closes
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Invalid empty submit triggers name, url error
    fireEvent.submit(screen.getByRole('button', { name: 'Add Core' }).closest('form')!);
    expect(onNotifyError).toHaveBeenCalledWith('Invalid Core form', 'Core name min 2 characters.');
    expect(screen.getByText('Core name min 2 characters.')).toBeInTheDocument();

    // Hidden Core Key does not affect the default Direct HTTP(S) transport.
    expect(screen.queryByLabelText('Core Key')).toBeNull();

    // Missing token when url set
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Villa Core' } });
    fireEvent.change(screen.getByLabelText('Domain URL'), { target: { value: 'https://core.local' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Add Core' }).closest('form')!);
    expect(screen.getByText('Bearer token required for Core Domain URL.')).toBeInTheDocument();

    // Toggle show token
    const tokenInput = screen.getByLabelText('Bearer Token');
    expect(tokenInput).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Show token' }));
    expect(tokenInput).toHaveAttribute('type', 'text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide token' }));

    fireEvent.change(tokenInput, { target: { value: 'rkc_123' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Add Core' }).closest('form')!);

    const payload = onAdd.mock.calls[0][0];
    expect(payload).toEqual({
      name: 'Villa Core',
      transportMode: 'http',
      url: 'https://core.local',
      token: 'rkc_123',
    });
    expect(payload).not.toHaveProperty('coreKey');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent(/Saving Core settings/i);
  });

  it('handles edit mode across transportModes, sync, remove, and optional fields', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const onClose = vi.fn();
    const onConfigure = vi.fn();
    const onSync = vi.fn();
    const onRemove = vi.fn();
    const onNotifyError = vi.fn();

    const coreHybrid = createMockCoreNode({
      id: 'c1',
      name: 'Hybrid Core',
      transportMode: 'hybrid',
      status: 'connected',
      latencyMs: 14,
      version: '1.3.0',
      error: 'Minor warning',
    });

    const { rerender } = render(
      <CoreConnectModal
        open={true}
        mode="edit"
        coreNode={coreHybrid}
        canRemove={true}
        onClose={onClose}
        onAdd={vi.fn()}
        onConfigure={onConfigure}
        onSync={onSync}
        onRemove={onRemove}
        onNotifyError={onNotifyError}
      />
    );

    expect(screen.getByText(/Direct Core \+ Cloud MQTTS/)).toBeInTheDocument();
    expect(screen.getByText('Minor warning')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Sync/i }));
    expect(onSync).toHaveBeenCalledWith('c1');

    // Submit with existing tokenSet & cleared name: blank token is omitted to preserve the saved secret.
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Save Core' }).closest('form')!);
    const hybridPayload = onConfigure.mock.calls[0][0];
    expect(hybridPayload).toEqual({
      coreId: 'c1',
      name: undefined,
      transportMode: 'hybrid',
      url: 'https://core.local:8787',
      coreKey: 'rkc-home-01',
    });
    expect(hybridPayload).not.toHaveProperty('token');

    // Cloud-mqtt mode without url/latency/version/mqtt connected
    const coreCloud = createMockCoreNode({
      id: 'c2',
      name: '',
      transportMode: 'cloud-mqtt',
      status: 'disconnected',
      urlSet: false,
      urlDisplay: undefined,
      tokenSet: false,
      latencyMs: undefined,
      version: undefined,
      zigbeeOnline: false,
      mqttStatus: { ...coreHybrid.mqttStatus, status: 'disconnected' },
    });

    rerender(
      <CoreConnectModal
        open={true}
        mode="edit"
        coreNode={coreCloud}
        canRemove={true}
        onClose={onClose}
        onAdd={vi.fn()}
        onConfigure={onConfigure}
        onSync={onSync}
        onRemove={onRemove}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.getByText(/Cloud MQTTS/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove Core' }));
    expect(onRemove).toHaveBeenCalledWith('c2');

    // Direct http mode and undefined coreNode guard
    const coreHttp = createMockCoreNode({ transportMode: 'http' });
    rerender(
      <CoreConnectModal
        open={true}
        mode="edit"
        coreNode={coreHttp}
        canRemove={false}
        onClose={onClose}
        onAdd={vi.fn()}
        onConfigure={onConfigure}
        onSync={onSync}
        onRemove={onRemove}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.getByText(/Direct Core · connected/)).toBeInTheDocument();

    rerender(
      <CoreConnectModal
        open={true}
        mode="edit"
        coreNode={undefined}
        canRemove={false}
        onClose={onClose}
        onAdd={vi.fn()}
        onConfigure={onConfigure}
        onSync={onSync}
        onRemove={onRemove}
        onNotifyError={onNotifyError}
      />
    );
    fireEvent.change(screen.getByLabelText('Domain URL'), { target: { value: 'https://x.io' } });
    fireEvent.change(screen.getByLabelText('Bearer Token'), { target: { value: 'tok' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Save Core' }).closest('form')!);
    expect(onConfigure).toHaveBeenCalledTimes(1);
  });

  it('validates Core URLs and confirms before using an unencrypted URL', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const onAdd = vi.fn();
    const onNotifyError = vi.fn();
    render(
      <CoreConnectModal
        open
        mode="add"
        canRemove={false}
        onClose={vi.fn()}
        onAdd={onAdd}
        onConfigure={vi.fn()}
        onSync={vi.fn()}
        onRemove={vi.fn()}
        onNotifyError={onNotifyError}
      />
    );
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Home Core' } });
    fireEvent.change(screen.getByLabelText('Domain URL'), { target: { value: 'javascript:alert(1)' } });
    fireEvent.change(screen.getByLabelText('Bearer Token'), { target: { value: 'token' } });
    const form = screen.getByRole('button', { name: 'Add Core' }).closest('form')!;
    fireEvent.submit(form);
    expect(screen.getByText('Use an http:// or https:// Core URL.')).toBeInTheDocument();
    expect(onAdd).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Domain URL'), { target: { value: 'http://core.local:8787' } });
    expect(screen.getByRole('note')).toHaveTextContent('local Core connections may use HTTP');
    fireEvent.submit(form);
    expect(confirm).toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.submit(form);
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ url: 'http://core.local:8787' }));
  });

  it('ignores unrelated activity/core changes and never falls back to an unrelated Core on add', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const existing = createMockCoreNode({ id: 'core-existing', name: 'Existing Core' });
    const onAdd = vi.fn().mockReturnValue('tp-core-add-1');
    const onNotifyError = vi.fn();
    const baseProps = {
      open: true,
      mode: 'add' as const,
      coreNode: existing,
      cores: [existing],
      canRemove: true,
      onClose: vi.fn(),
      onAdd,
      onConfigure: vi.fn(),
      onSync: vi.fn(),
      onRemove: vi.fn(),
      onNotifyError,
    };
    const { rerender } = render(<CoreConnectModal {...baseProps} />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Villa Core' } });
    fireEvent.change(screen.getByLabelText('Domain URL'), {
      target: { value: 'https://villa.local' },
    });
    fireEvent.change(screen.getByLabelText('Bearer Token'), { target: { value: 'rkc_villa' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Add Core' }).closest('form')!);
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server response/i);

    // Arbitrary activity and unrelated Core state updates do not resolve the submit.
    rerender(
      <CoreConnectModal
        {...baseProps}
        activityLogs={[
          {
            id: 'log-unrelated',
            timestamp: new Date().toISOString(),
            deviceOrPlace: 'Villa Core',
            roomName: 'Edge Node',
            source: 'RuangKitCore',
            sourceDetail: 'https://villa.local',
            statusLabel: 'Connected',
            badgeTone: 'green',
          },
        ]}
        coreNode={{ ...existing, status: 'error', error: 'Unrelated error' }}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server response/i);

    const unrelatedAdded = createMockCoreNode({ id: 'core-other', name: 'Other Core' });
    rerender(
      <CoreConnectModal
        {...baseProps}
        coreNode={unrelatedAdded}
        cores={[existing, unrelatedAdded]}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server response/i);

    // Matching acknowledgement without the requested Core is reported as unconfirmed.
    rerender(
      <CoreConnectModal
        {...baseProps}
        coreNode={unrelatedAdded}
        cores={[existing, unrelatedAdded]}
        commandResult={{
          seq: 1,
          action: 'core:add',
          traceparent: 'tp-core-add-1',
          ok: true,
        }}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/Unconfirmed/i);
    expect(screen.queryByText(/Other Core connected/i)).toBeNull();
    expect(screen.queryByText(/Core added/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onAdd).toHaveBeenCalledTimes(2);
    const added = createMockCoreNode({ id: 'core-villa', name: 'Villa Core', status: 'connected' });
    rerender(
      <CoreConnectModal
        {...baseProps}
        cores={[existing, unrelatedAdded, added]}
        commandResult={{
          seq: 2,
          action: 'core:add',
          traceparent: 'tp-core-add-1',
          ok: true,
        }}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('Villa Core connected.');
  });

  it('matches edit acknowledgements to the target Core and surfaces server rejection', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const target = createMockCoreNode({
      id: 'core-target',
      name: 'Target Core',
      status: 'disconnected',
    });
    const other = createMockCoreNode({ id: 'core-other', name: 'Other Core' });
    const onConfigure = vi
      .fn()
      .mockReturnValueOnce('tp-core-edit-1')
      .mockReturnValueOnce('tp-core-edit-2');
    const baseProps = {
      open: true,
      mode: 'edit' as const,
      coreNode: target,
      cores: [target, other],
      canRemove: true,
      onClose: vi.fn(),
      onAdd: vi.fn(),
      onConfigure,
      onSync: vi.fn(),
      onRemove: vi.fn(),
      onNotifyError: vi.fn(),
    };
    const { rerender } = render(<CoreConnectModal {...baseProps} />);
    fireEvent.submit(screen.getByRole('button', { name: 'Save Core' }).closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server response/i);

    // Wrong command/action does not resolve this submit.
    rerender(
      <CoreConnectModal
        {...baseProps}
        commandResult={{
          seq: 1,
          action: 'core:configure',
          traceparent: 'tp-wrong',
          ok: true,
        }}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server response/i);

    rerender(
      <CoreConnectModal
        {...baseProps}
        commandResult={{
          seq: 2,
          action: 'core:configure',
          traceparent: 'tp-core-edit-1',
          ok: false,
          problem: {
            type: 'https://ruangkit.io/problems/validation-error',
            title: 'Validation',
            status: 422,
            detail: 'Core rejected the update.',
          },
        }}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Core rejected the update.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onConfigure).toHaveBeenCalledTimes(2);

    rerender(
      <CoreConnectModal
        {...baseProps}
        coreNode={{ ...target, status: 'connected', error: undefined }}
        cores={[{ ...target, status: 'connected', error: undefined }, other]}
        commandResult={{
          seq: 3,
          action: 'core:configure',
          traceparent: 'tp-core-edit-2',
          ok: true,
        }}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('Target Core connected.');
  });

  it('bounds pending Core submits with timeout, retry, and disconnect feedback', () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const onAdd = vi
      .fn()
      .mockReturnValueOnce('tp-core-timeout-1')
      .mockReturnValueOnce('tp-core-timeout-2');
    const baseProps = {
      open: true,
      mode: 'add' as const,
      cores: [],
      wsStatus: 'open' as const,
      canRemove: false,
      onClose: vi.fn(),
      onAdd,
      onConfigure: vi.fn(),
      onSync: vi.fn(),
      onRemove: vi.fn(),
      onNotifyError: vi.fn(),
    };
    const { rerender } = render(<CoreConnectModal {...baseProps} />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Villa Core' } });
    fireEvent.change(screen.getByLabelText('Domain URL'), {
      target: { value: 'https://villa.local' },
    });
    fireEvent.change(screen.getByLabelText('Bearer Token'), { target: { value: 'rkc_villa' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Add Core' }).closest('form')!);
    expect(onAdd).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(COMMAND_PENDING_TIMEOUT_MS);
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/timed out/i);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onAdd).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for server response/i);

    rerender(<CoreConnectModal {...baseProps} wsStatus="closed" />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Connection lost/i);
    vi.useRealTimers();
  });
});
