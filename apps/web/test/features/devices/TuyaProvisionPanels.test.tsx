// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  TuyaCloudPanel,
  TuyaLocalPanel,
} from '../../../src/features/devices/TuyaProvisionPanels.tsx';

describe('TuyaProvisionPanels', () => {
  it('wires discovery, selected LAN device, and explicit cloud-key import in TuyaLocalPanel', () => {
    const onDiscover = vi.fn();
    const onSelectDiscovered = vi.fn();
    const setImportCloudKey = vi.fn();
    render(
      <TuyaLocalPanel
        cloudConfigured
        discoveryShown
        discoveredLan={[{ id: 'lan-1', ip: '192.168.1.50', version: '3.4' }]}
        localDeviceId=""
        setLocalDeviceId={vi.fn()}
        localKey=""
        setLocalKey={vi.fn()}
        localIp=""
        setLocalIp={vi.fn()}
        localVersion="3.3"
        setLocalVersion={vi.fn()}
        importCloudKey={false}
        setImportCloudKey={setImportCloudKey}
        name=""
        setName={vi.fn()}
        pending={false}
        onDiscover={onDiscover}
        onSelectDiscovered={onSelectDiscovered}
        onSubmit={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Scan LAN' }));
    expect(onDiscover).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('lan-1').closest('button')!);
    expect(onSelectDiscovered).toHaveBeenCalledWith({
      id: 'lan-1',
      ip: '192.168.1.50',
      version: '3.4',
    });
    fireEvent.click(screen.getByRole('checkbox'));
    expect(setImportCloudKey).toHaveBeenCalledWith(true);
  });

  it('shows configured cloud status, guard state, and explicit sync/reconfigure actions', () => {
    const onSync = vi.fn();
    const onEditConfig = vi.fn();
    render(
      <TuyaCloudPanel
        configured
        editingConfig={false}
        region="sg"
        setRegion={vi.fn()}
        clientId=""
        setClientId={vi.fn()}
        clientSecret=""
        setClientSecret={vi.fn()}
        uid=""
        setUid={vi.fn()}
        pending={false}
        status={{
          cloudStatus: 'error',
          region: 'sg',
          pulsarStatus: 'error',
          clientIdSet: true,
          localDevicesOnline: 0,
          discoveredLan: [],
          error: 'credentials rejected',
          requestUsage: {
            manualOnly: true,
            localEstimate: true,
            note: 'test',
            budget: { dailyLimit: 5, used: 5, remaining: 0, exhausted: true },
          },
        }}
        guardBlocked
        guardReason="Daily budget exhausted"
        usage={{
          manualOnly: true,
          localEstimate: true,
          note: 'test',
          today: { attempts: 2, failures: 1, blocked: 0, coalesced: 0, byCategory: {} },
          budget: { dailyLimit: 5, used: 5, remaining: 0, exhausted: true },
        }}
        deviceCount={2}
        onConfigure={vi.fn()}
        onSync={onSync}
        onEditConfig={onEditConfig}
      />
    );
    expect(screen.getByText('credentials rejected')).toBeInTheDocument();
    expect(screen.getByText(/Cloud manual request guard active/i)).toBeInTheDocument();
    expect(screen.getByText(/2 Tuya Cloud devices available/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sync Devices' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Reconfigure' }));
    expect(onEditConfig).toHaveBeenCalledWith(true);
  });
});
