// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { RemovedDevicesPanel } from '../../../src/features/devices/RemovedDevicesPanel.tsx';
import { deviceRemovalKey } from '@ruangkit/contracts';

const TRACE = '00-33333333333333333333333333333333-4444444444444444-01';
const key = deviceRemovalKey({ coreId: 'core-1', protocol: 'tuya_cloud', tuyaMode: 'cloud', tuyaDeviceId: 'native-1' });

describe('web/devices/RemovedDevicesPanel - explicit reimport', () => {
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

    rerender(
      <RemovedDevicesPanel
        removedKeys={[key]}
        onRestore={onRestore}
        commandResult={{ seq: 1, action: 'device:reimport', traceparent: TRACE, ok: false, problem: { detail: 'No cached Core inventory found.' } }}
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
        commandResult={{ seq: 2, action: 'device:reimport', traceparent: TRACE, ok: true }}
      />
    );
    expect(screen.queryByLabelText('Removed devices')).toBeNull();
  });
});
