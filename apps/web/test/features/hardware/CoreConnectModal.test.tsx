// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { CoreConnectModal } from '../../../src/features/hardware/CoreConnectModal.tsx';
import { createMockCoreNode } from '../../fixtures/mockAppState.ts';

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

    // Missing token when url set
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Villa Core' } });
    fireEvent.change(screen.getByLabelText('Domain URL'), { target: { value: 'https://core.local' } });
    fireEvent.change(screen.getByLabelText('Core Key (optional)'), { target: { value: 'rkc-custom-01' } });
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

    expect(onAdd).toHaveBeenCalledWith({
      name: 'Villa Core',
      transportMode: 'hybrid',
      url: 'https://core.local',
      token: 'rkc_123',
      coreKey: 'rkc-custom-01',
    });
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

    // Submit with existing tokenSet & cleared name (falls back to undefined)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Save Core' }).closest('form')!);
    expect(onConfigure).toHaveBeenCalledWith({
      coreId: 'c1',
      name: undefined,
      transportMode: 'hybrid',
      url: 'https://core.local:8787',
      token: undefined,
      coreKey: 'rkc-home-01',
    });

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
});
