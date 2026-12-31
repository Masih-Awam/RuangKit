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

  it('requires explicit confirmation, correlates ack by traceparent, and keeps removed status on rejection', () => {
    const onRestore = vi.fn(() => TRACE);
    const { rerender } = render(
      <RemovedDevicesPanel removedKeys={[key]} onRestore={onRestore} commandResult={null} />
    );
    expect(screen.getByLabelText('Removed devices')).toHaveTextContent('tuya_cloud');
    expect(screen.getByText(/does not unpair or reset the physical device/)).toBeInTheDocument();
    expect(onRestore).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    expect(onRestore).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm restore' }));
    expect(onRestore).toHaveBeenCalledWith({ key, forceReimport: true, name: 'native-1' });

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
});
