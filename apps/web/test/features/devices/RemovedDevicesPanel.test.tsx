// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { RemovedDevicesPanel } from '../../../src/features/devices/RemovedDevicesPanel.tsx';
import { deviceRemovalKey } from '@ruangkit/contracts';
import { SUBMISSION_TIMEOUT_MS } from '../../../src/features/devices/provisionModalHelpers.ts';

const TRACE = '00-33333333333333333333333333333333-4444444444444444-01';
const key = deviceRemovalKey({ coreId: 'core-1', protocol: 'tuya_cloud', tuyaMode: 'cloud', tuyaDeviceId: 'native-1' });

describe('web/devices/RemovedDevicesPanel - explicit reimport', () => {
  afterEach(() => vi.useRealTimers());

  it('renders nothing for empty list, stays collapsed by default, and requires explicit confirmation with trace correlation', () => {
    const onRestore = vi.fn(() => TRACE);
    const { container } = render(<RemovedDevicesPanel removedKeys={[]} onRestore={onRestore} commandResult={null} />);
    expect(container.firstChild).toBeNull();

    const { rerender } = render(
      <RemovedDevicesPanel removedKeys={[key]} onRestore={onRestore} commandResult={null} />
    );
    const toggle = screen.getByRole('button', { name: /Removed devices \(1\)/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('Removed devices')).toHaveTextContent('Tuya Cloud');
    expect(onRestore).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    expect(screen.getByText(/without resetting the physical device/)).toBeInTheDocument();
    expect(onRestore).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm restore' }));
    expect(onRestore).toHaveBeenCalledWith({ key, forceReimport: true, commandTopic: null });

    // Delayed ack with unrelated traceparent/action must not close or clear pending.
    rerender(
      <RemovedDevicesPanel
        removedKeys={[key]}
        onRestore={onRestore}
        commandResult={{ seq: 1, action: 'device:provision', traceparent: TRACE, ok: true }}
      />
    );
    expect(screen.getByRole('button', { name: 'Confirm restore' })).toBeDisabled();

    rerender(
      <RemovedDevicesPanel
        removedKeys={[key]}
        onRestore={onRestore}
        commandResult={{ seq: 2, action: 'device:reimport', traceparent: TRACE, ok: false, problem: { detail: 'No cached Core inventory found.' } }}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('No cached Core inventory found.');
    expect(screen.getByLabelText('Removed devices')).toBeInTheDocument();

    // Error auto-expands, and clicking Hide collapses cleanly while keeping error discoverable.
    fireEvent.click(screen.getByRole('button', { name: /Removed devices \(1\)/i }));
    expect(screen.getByRole('button', { name: /Removed devices \(1\)/i })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText(/Error · Manage/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Removed devices \(1\)/i }));

    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm restore' }));
    rerender(
      <RemovedDevicesPanel
        removedKeys={[]}
        onRestore={onRestore}
        commandResult={{ seq: 3, action: 'device:reimport', traceparent: TRACE, ok: true }}
      />
    );
    expect(screen.queryByLabelText('Removed devices')).toBeNull();
  });

  it('reports unknown outcome on the shared 30s lifecycle timeout without automatic retry', () => {
    vi.useFakeTimers();
    const onRestore = vi.fn(() => TRACE);
    render(<RemovedDevicesPanel removedKeys={[key]} onRestore={onRestore} commandResult={null} />);
    fireEvent.click(screen.getByRole('button', { name: /Removed devices \(1\)/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm restore' }));
    expect(onRestore).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(SUBMISSION_TIMEOUT_MS - 1); });
    expect(screen.getByRole('button', { name: 'Confirm restore' })).toBeDisabled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByRole('alert')).toHaveTextContent(/outcome unknown/i);
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Confirm restore' })).toBeEnabled();
  });

  it('preserves captured user name when confirming a captured MQTT binding', () => {
    const capturedKey = JSON.stringify(['core-1', 'mqtt', '', 'home/captured/data']);
    const onRestore = vi.fn(() => TRACE);
    render(
      <RemovedDevicesPanel
        removedKeys={[capturedKey]}
        removedBindings={{
          [capturedKey]: {
            coreId: 'core-1', protocol: 'mqtt', mode: '', nativeId: 'home/captured/data',
            name: 'User Renamed Sensor', commandTopic: 'home/captured/set',
            commandMapping: { level: 'brightness' },
          },
        }}
        onRestore={onRestore}
        commandResult={null}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Removed devices \(1\)/i }));
    expect(screen.getByText(/User Renamed Sensor/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm restore' }));
    expect(onRestore).toHaveBeenCalledWith({ key: capturedKey, forceReimport: true });
  });

  it('submits explicit legacy MQTT recovery configuration from the restore form', () => {
    const legacyKey = JSON.stringify(['core-1', 'mqtt', '', 'home/legacy/data']);
    const onRestore = vi.fn(() => TRACE);
    render(<RemovedDevicesPanel removedKeys={[legacyKey]} onRestore={onRestore} commandResult={null} />);
    fireEvent.click(screen.getByRole('button', { name: /Removed devices \(1\)/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    fireEvent.change(screen.getByLabelText('Restore command topic for home/legacy/data'), { target: { value: 'home/legacy/custom' } });
    fireEvent.change(screen.getByLabelText('Restore power key for home/legacy/data'), { target: { value: 'relay' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm restore' }));
    expect(onRestore).toHaveBeenCalledWith({
      key: legacyKey, forceReimport: true,
      commandTopic: 'home/legacy/custom', commandKey: 'relay',
      commandMapping: { power: 'relay' },
    });
  });
});
