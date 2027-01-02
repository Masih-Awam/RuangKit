import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Device } from '@ruangkit/contracts';
import { TuyaCloudIrModal } from '../../../src/features/devices/TuyaCloudIrModal.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const CLOUD_BLASTER: Device = {
  id: 'cloud-dev-1',
  name: 'Tuya bgnl',
  category: 'climate',
  roomId: 'room-1',
  isOn: false,
  isFavorite: false,
  lastSeen: '2027-01-02T06:00:00Z',
  online: true,
  protocol: 'tuya_cloud',
  tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
  tuyaMode: 'cloud',
  tuyaCategory: 'wnykq',
  tuyaCanonicalDeviceId: 'd_cloudhub001',
  tuyaCanonicalCoreId: 'core-1',
};

const FIVE_REMOTES = [
  { deviceId: 'd_cloudhub001', remoteId: 'r1', remoteName: 'TV', categoryId: 2, brandId: 32, brandName: 'LG', remoteIndex: 1192, isDiy: false, stale: false, fetchedAt: '2027-01-02T06:00:00Z', updatedAt: '2027-01-02T06:00:00Z' },
  { deviceId: 'd_cloudhub001', remoteId: 'r2', remoteName: 'Air', categoryId: 5, brandId: 187, brandName: 'DaiKin', remoteIndex: 10502, isDiy: false, stale: false, fetchedAt: '2027-01-02T06:00:00Z', updatedAt: '2027-01-02T06:00:00Z' },
  { deviceId: 'd_cloudhub001', remoteId: 'r3', remoteName: 'Air', categoryId: 5, brandId: 10, brandName: 'Gree', remoteIndex: 4001, isDiy: false, stale: false, fetchedAt: '2027-01-02T06:00:00Z', updatedAt: '2027-01-02T06:00:00Z' },
  { deviceId: 'd_cloudhub001', remoteId: 'r4', remoteName: 'Fan DIY', categoryId: 8, brandId: 0, brandName: '', remoteIndex: 0, isDiy: true, stale: false, fetchedAt: '2027-01-02T06:00:00Z', updatedAt: '2027-01-02T06:00:00Z' },
  { deviceId: 'd_cloudhub001', remoteId: 'r5', remoteName: 'Set-Top Box', categoryId: 3, brandId: 99, brandName: 'STB', remoteIndex: 300, isDiy: false, stale: false, fetchedAt: '2027-01-02T06:00:00Z', updatedAt: '2027-01-02T06:00:00Z' },
];

describe('TuyaCloudIrModal', () => {
  it('renders 5 cached remotes with duplicate-name IDs, refreshes explicitly, and preserves list on 429', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/tuya/cloud/ir/remotes?deviceId=d_cloudhub001')) {
        return new Response(JSON.stringify({ remotes: FIVE_REMOTES, remoteCount: 5, cached: true }), { status: 200 });
      }
      if (url.endsWith('/tuya/cloud/ir/operations?deviceId=d_cloudhub001')) {
        return new Response(JSON.stringify({ operations: [] }), { status: 200 });
      }
      if (url.endsWith('/tuya/cloud/ir/remotes/refresh') && init?.method === 'POST') {
        return new Response(JSON.stringify({ detail: 'Rate limit exceeded (429)' }), { status: 429 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<TuyaCloudIrModal open device={CLOUD_BLASTER} token="tok" coreId="core-1" onClose={() => {}} />);

    await screen.findByText('TV');
    expect(screen.getAllByText('Air')).toHaveLength(2);
    expect(screen.getByText('ID: r2')).toBeTruthy();
    expect(screen.getByText('ID: r3')).toBeTruthy();
    expect(screen.getByText('Fan DIY')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Refresh from Tuya/i }));
    await screen.findByRole('alert');
    expect(screen.getByText(/Rate limit exceeded/i)).toBeTruthy();
    // Cached remotes remain visible after failed refresh
    expect(screen.getByText('TV')).toBeTruthy();
  });

  it('supports Cloud DIY learning start -> check signal -> save remote without polling', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/tuya/cloud/ir/remotes?deviceId=d_cloudhub001')) {
        return new Response(JSON.stringify({ remotes: [], remoteCount: 0 }), { status: 200 });
      }
      if (url.endsWith('/tuya/cloud/ir/operations?deviceId=d_cloudhub001')) {
        return new Response(JSON.stringify({ operations: [] }), { status: 200 });
      }
      if (url.endsWith('/tuya/cloud/ir/learn/start')) {
        return new Response(JSON.stringify({
          operation: {
            id: 'cirop_1', deviceId: 'd_cloudhub001', remoteName: 'Desk Fan', categoryId: 8,
            keyName: 'Power', hasCapturedSignal: false, state: 'waiting', cleanupRequired: true,
            requestId: 'r1', createdAt: '2027-01-02T06:00:00Z', updatedAt: '2027-01-02T06:00:00Z', deadlineAt: '2027-01-02T06:01:00Z',
          },
        }), { status: 200 });
      }
      if (url.endsWith('/tuya/cloud/ir/learn/check')) {
        return new Response(JSON.stringify({
          operation: {
            id: 'cirop_1', deviceId: 'd_cloudhub001', remoteName: 'Desk Fan', categoryId: 8,
            keyName: 'Power', hasCapturedSignal: true, state: 'captured', cleanupRequired: false,
            requestId: 'r1', createdAt: '2027-01-02T06:00:00Z', updatedAt: '2027-01-02T06:00:01Z', deadlineAt: '2027-01-02T06:01:00Z',
          },
        }), { status: 200 });
      }
      if (url.endsWith('/tuya/cloud/ir/learn/save')) {
        return new Response(JSON.stringify({ remoteId: 'diy_1', operation: { id: 'cirop_1', state: 'saved' } }), { status: 200 });
      }
      if (url.endsWith('/tuya/cloud/ir/remotes/refresh')) {
        return new Response(JSON.stringify({ remotes: FIVE_REMOTES, remoteCount: 5 }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<TuyaCloudIrModal open device={CLOUD_BLASTER} token="tok" coreId="core-1" onClose={() => {}} />);
    await screen.findByText('No cached Cloud remotes yet');

    fireEvent.click(screen.getByRole('button', { name: 'Learn New Remote' }));
    fireEvent.change(screen.getByPlaceholderText(/Bedroom Fan/i), { target: { value: 'Desk Fan' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start Learning' }));

    await screen.findByRole('button', { name: 'Check Signal' });
    fireEvent.click(screen.getByRole('button', { name: 'Check Signal' }));

    await screen.findByRole('button', { name: 'Save Remote' });
    fireEvent.click(screen.getByRole('button', { name: 'Save Remote' }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/learn/save'))).toBe(true);
    });
  });

  it('CIR15: does not advertise multi-key Preset AC Control for singleAir or unverified AC remotes', async () => {
    const remotes = [
      { ...FIVE_REMOTES[1], remoteId: 'r_single', remoteName: 'Single Air AC', remoteKind: 'preset', keysFetchedAt: '2027-01-02T06:00:00Z', singleAir: true },
      { ...FIVE_REMOTES[1], remoteId: 'r_unloaded', remoteName: 'Unloaded AC', remoteKind: 'preset', keysFetchedAt: null, singleAir: null },
    ];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/tuya/cloud/ir/remotes?deviceId=d_cloudhub001')) {
        return new Response(JSON.stringify({ remotes, remoteCount: 2 }), { status: 200 });
      }
      if (url.endsWith('/tuya/cloud/ir/operations?deviceId=d_cloudhub001')) {
        return new Response(JSON.stringify({ operations: [] }), { status: 200 });
      }
      if (url.includes('/keys?')) {
        return new Response(JSON.stringify({ remote: remotes[0], keys: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));

    render(<TuyaCloudIrModal open device={CLOUD_BLASTER} token="tok" coreId="core-1" onClose={() => {}} />);
    await screen.findByText('Single Air AC');
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
    await screen.findByText(/Single-key AC remote/i);
    expect(screen.queryByText('Preset AC Control')).toBeNull();
  });

  it('CIR21/CIR25: renders 5 preset AC keys sharing vendorKeyId=0 with distinct identities and sends selectedKeyId + keyId=0', async () => {
    const acRemote = { ...FIVE_REMOTES[1], remoteId: 'r_ac5', remoteName: 'AC Five Keys', remoteKind: 'preset', keysFetchedAt: '2027-01-02T06:00:00Z', singleAir: false };
    const acKeys = [
      { deviceId: 'd_cloudhub001', remoteId: 'r_ac5', keyId: 'preset:111', vendorKeyId: 0, key: 'F', keyName: 'Fan', standardKey: true, updatedAt: '2027-01-02T06:00:00Z' },
      { deviceId: 'd_cloudhub001', remoteId: 'r_ac5', keyId: 'preset:222', vendorKeyId: 0, key: 'M', keyName: 'Mode', standardKey: true, updatedAt: '2027-01-02T06:00:00Z' },
      { deviceId: 'd_cloudhub001', remoteId: 'r_ac5', keyId: 'preset:333', vendorKeyId: 0, key: 'PowerOff', keyName: 'Power Off', standardKey: true, updatedAt: '2027-01-02T06:00:00Z' },
      { deviceId: 'd_cloudhub001', remoteId: 'r_ac5', keyId: 'preset:444', vendorKeyId: 0, key: 'PowerOn', keyName: 'Power On', standardKey: true, updatedAt: '2027-01-02T06:00:00Z' },
      { deviceId: 'd_cloudhub001', remoteId: 'r_ac5', keyId: 'preset:555', vendorKeyId: 0, key: 'T', keyName: 'Temp', standardKey: true, updatedAt: '2027-01-02T06:00:00Z' },
    ];
    const sendBodies: Array<Record<string, unknown>> = [];
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/tuya/cloud/ir/remotes?deviceId=d_cloudhub001')) {
        return new Response(JSON.stringify({ remotes: [acRemote], remoteCount: 1 }), { status: 200 });
      }
      if (url.endsWith('/tuya/cloud/ir/operations?deviceId=d_cloudhub001')) {
        return new Response(JSON.stringify({ operations: [] }), { status: 200 });
      }
      if (url.includes('/keys?')) {
        return new Response(JSON.stringify({ remote: acRemote, keys: acKeys }), { status: 200 });
      }
      if (url.endsWith('/send')) {
        sendBodies.push(JSON.parse(String(init?.body || '{}')));
        return new Response(JSON.stringify({ ok: true, status: 'accepted_by_vendor', remoteId: 'r_ac5' }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));

    render(<TuyaCloudIrModal open device={CLOUD_BLASTER} token="tok" coreId="core-1" onClose={() => {}} />);
    await screen.findByText('AC Five Keys');
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await screen.findByRole('button', { name: 'Power Off' });
    expect(screen.getByRole('button', { name: 'Power On' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fan' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mode' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Temp' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Power Off' }));
    await waitFor(() => expect(sendBodies).toHaveLength(1));
    expect(sendBodies[0]).toEqual({
      deviceId: 'd_cloudhub001',
      selectedKeyId: 'preset:333',
      key: 'PowerOff',
      keyId: 0,
      standardKey: true,
    });
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
