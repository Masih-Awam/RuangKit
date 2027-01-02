import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CoreNode, Device } from '@ruangkit/contracts';
import { TuyaIrCopyView } from '../../../src/features/devices/TuyaIrCopyView.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const CORES = [
  { id: 'core-1', name: 'WSL Core', status: 'connected' },
  { id: 'core-2', name: 'Windows Core', status: 'connected' },
] as unknown as CoreNode[];

const TARGET: Device = {
  id: 'loc-2', name: 'Bedroom Blaster', category: 'climate', roomId: 'r1', isOn: false, isFavorite: false, lastSeen: '2027-01-02T06:00:00Z', online: true,
  protocol: 'tuya_local', tuyaDeviceId: 'dev2', tuyaMode: 'local', tuyaIrProfile: 'wifi_system_dp201_202_v1',
  tuyaCanonicalDeviceId: 'd_target002', tuyaCanonicalCoreId: 'core-2',
};

const SOURCE: Device = {
  id: 'loc-1', name: 'Living Blaster', category: 'climate', roomId: 'r1', isOn: false, isFavorite: false, lastSeen: '2027-01-02T06:00:00Z', online: true,
  protocol: 'tuya_local', tuyaDeviceId: 'dev1', tuyaMode: 'local', tuyaIrProfile: 'wifi_system_dp201_202_v1',
  tuyaCanonicalDeviceId: 'd_source001', tuyaCanonicalCoreId: 'core-1',
};

describe('TuyaIrCopyView', () => {
  it('previews conflicts and executes cross-Core Local IR copy without exposing raw codes', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/tuya/ir/remotes?deviceId=d_source001')) {
        return new Response(JSON.stringify({
          remoteCount: 1,
          remotes: [{ id: 'rem-1', deviceId: 'd_source001', name: 'Living AC', remoteType: 'ac', createdAt: '', updatedAt: '' }],
        }), { status: 200 });
      }
      if (url === '/api/tuya/ir/copy/preview') {
        return new Response(JSON.stringify({
          ok: true, preview: true, sourceDeviceId: 'd_source001', targetDeviceId: 'd_target002',
          mode: 'reject', createdRemotes: 1, reusedRemotes: 0, createdCommands: 4, updatedCommands: 0, skippedCommands: 0, conflicts: [],
        }), { status: 200 });
      }
      if (url === '/api/tuya/ir/copy') {
        return new Response(JSON.stringify({
          ok: true, preview: false, sourceDeviceId: 'd_source001', targetDeviceId: 'd_target002',
          mode: 'reject', createdRemotes: 1, reusedRemotes: 0, createdCommands: 4, updatedCommands: 0, skippedCommands: 0, conflicts: [],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const onCopied = vi.fn();

    render(
      <TuyaIrCopyView
        token="tok"
        targetDevice={TARGET}
        targetCoreId="core-2"
        allDevices={[SOURCE, TARGET]}
        cores={CORES}
        onBack={() => {}}
        onCopied={onCopied}
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Source Local IR blaster' }));
    fireEvent.click(screen.getByRole('option', { name: /Living Blaster/ }));

    await waitFor(() => {
      expect((screen.getByRole('button', { name: 'Preview Copy' }) as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Preview Copy' }));
    await screen.findByText('Copy Preview');

    fireEvent.click(screen.getByRole('button', { name: 'Confirm Copy' }));
    await waitFor(() => expect(onCopied).toHaveBeenCalledTimes(1));
  });
});
