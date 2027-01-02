// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { TuyaIrModal } from '../../../src/features/devices/TuyaIrModal.tsx';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const canonical = 'd_0123456789abcdef01234567';
const device = {
  id: canonical,
  name: 'Tuya bgnl',
  coreId: 'core-1',
  tuyaMode: 'local' as const,
  irProfile: 'wifi_system_dp201_202_v1',
  online: true,
};

describe('TuyaIrModal guided setup wizard', () => {
  beforeEach(() => vi.spyOn(globalThis, 'fetch'));
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('walks through empty library -> AC type -> remote name -> AC learning -> completion -> remote detail', async () => {
    const acRemote = {
      id: 'rem-ac',
      deviceId: canonical,
      name: 'Living Room AC',
      remoteType: 'ac' as const,
      createdAt: '2027-01-02T00:00:00Z',
      updatedAt: '2027-01-02T00:00:00Z',
    };
    const acCode = {
      id: 'code-ac-1',
      remoteId: 'rem-ac',
      commandName: 'ac_cool_24c_auto',
      climateState: { power: 'on' as const, mode: 'cool' as const, tempC: 24, fan: 'auto' as const },
      encodingFormat: 'wifi_system_dp_base64_v1',
      profile: 'wifi_system_dp201_202_v1',
      createdAt: '2027-01-02T00:00:00Z',
      updatedAt: '2027-01-02T00:00:00Z',
    };

    let created = false;
    let learned = false;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?') && method === 'GET') {
        return jsonResponse(created ? { remoteCount: 1, remotes: [acRemote] } : { remoteCount: 0, remotes: [] });
      }
      if (url.endsWith('/remotes') && method === 'POST') {
        created = true;
        return jsonResponse(acRemote);
      }
      if (url.includes('/operations?') && method === 'GET') return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-ac/codes')) {
        return jsonResponse({ codes: learned ? [acCode] : [] });
      }
      if (url.endsWith('/learn') && method === 'POST') {
        learned = true;
        return jsonResponse({
          id: 'op-ac',
          deviceId: canonical,
          remoteName: 'Living Room AC',
          commandName: 'ac_cool_24c_auto',
          state: 'completed',
          cleanupRequired: false,
          createdAt: '2027-01-02T00:00:00Z',
          updatedAt: '2027-01-02T00:00:01Z',
          deadlineAt: '2027-01-02T00:00:30Z',
        });
      }
      return jsonResponse({}, 404);
    });

    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    expect(await screen.findByText('No IR remotes yet')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add Remote' }));
    expect(screen.getByText('What kind of appliance is this?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Air Conditioner \(AC\)/i }));

    expect(screen.getByText('Name your remote')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Wizard remote name'), { target: { value: 'Living Room AC' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Learning' }));

    expect(await screen.findByText('Teach Living Room AC')).toBeInTheDocument();
    expect(screen.getByLabelText('AC learn power')).toBeInTheDocument();
    expect(screen.getByLabelText('AC learn temperature')).toHaveValue(24);

    fireEvent.click(screen.getByRole('button', { name: 'Start Learning' }));
    expect(await screen.findByText(/Learned/)).toHaveTextContent(/ac_cool_24c_auto/);

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByText('Living Room AC is ready')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Open Remote' }));
    expect(await screen.findByText('Learned AC Settings')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Press ac_cool_24c_auto' })).toBeInTheDocument();
  });

  it('handles generic appliance timeout and retry cleanly', async () => {
    const tvRemote = {
      id: 'rem-tv',
      deviceId: canonical,
      name: 'Living Room TV',
      remoteType: 'generic' as const,
      createdAt: '2027-01-02T00:00:00Z',
      updatedAt: '2027-01-02T00:00:00Z',
    };
    let created = false;
    let attempt = 0;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?') && method === 'GET') {
        return jsonResponse(created ? { remoteCount: 1, remotes: [tvRemote] } : { remoteCount: 0, remotes: [] });
      }
      if (url.endsWith('/remotes') && method === 'POST') {
        created = true;
        return jsonResponse(tvRemote);
      }
      if (url.includes('/operations?') && method === 'GET') return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-tv/codes')) return jsonResponse({ codes: [] });
      if (url.endsWith('/learn') && method === 'POST') {
        attempt += 1;
        return jsonResponse({
          id: `op-${attempt}`,
          deviceId: canonical,
          remoteName: 'Living Room TV',
          commandName: 'Volume Up',
          state: attempt === 1 ? 'timed_out' : 'completed',
          cleanupRequired: false,
          createdAt: '2027-01-02T00:00:00Z',
          updatedAt: '2027-01-02T00:00:30Z',
          deadlineAt: '2027-01-02T00:00:30Z',
        });
      }
      return jsonResponse({}, 404);
    });

    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Remote' }));
    fireEvent.click(screen.getByRole('button', { name: /Other Appliance/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Learning' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Volume Up' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Volume Up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start Learning' }));
    expect(await screen.findByText(/Timed out waiting for "Volume Up"/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText(/Learned/)).toHaveTextContent(/Volume Up/);
  });

  it('UX01-UX02: blocks Done when 0 valid learned settings exist, allows Finish Later, and blocks Done during pending cleanup', async () => {
    const acRemote = {
      id: 'rem-ac',
      deviceId: canonical,
      name: 'Living Room AC',
      remoteType: 'ac' as const,
      createdAt: '2027-01-02T00:00:00Z',
      updatedAt: '2027-01-02T00:00:00Z',
    };
    let created = false;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?') && method === 'GET') {
        return jsonResponse(created ? { remoteCount: 1, remotes: [acRemote] } : { remoteCount: 0, remotes: [] });
      }
      if (url.endsWith('/remotes') && method === 'POST') {
        created = true;
        return jsonResponse(acRemote);
      }
      if (url.includes('/operations?') && method === 'GET') return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-ac/codes')) return jsonResponse({ codes: [] });
      return jsonResponse({}, 404);
    });

    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Remote' }));
    fireEvent.click(screen.getByRole('button', { name: /Air Conditioner \(AC\)/i }));
    fireEvent.change(screen.getByLabelText('Wizard remote name'), { target: { value: 'Living Room AC' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Learning' }));

    expect(await screen.findByText('Teach Living Room AC')).toBeInTheDocument();
    // Done must be disabled when 0 valid AC settings are learned (UX01).
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
    // Finish Later returns to Remote Library without claiming readiness.
    fireEvent.click(screen.getByRole('button', { name: 'Finish Later' }));
    expect(await screen.findByText('Remote Library')).toBeInTheDocument();
    expect(screen.queryByText(/is ready/)).toBeNull();
  });

  it('UX04: recovers active AC learning state and remote ownership across close/reopen', async () => {
    const acRemote = {
      id: 'rem-ac',
      deviceId: canonical,
      name: 'Living Room AC',
      remoteType: 'ac' as const,
      createdAt: '2027-01-02T00:00:00Z',
      updatedAt: '2027-01-02T00:00:00Z',
    };
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 1, remotes: [acRemote] });
      if (url.includes('/operations?')) {
        return jsonResponse({
          operations: [{
            id: 'op-reopen',
            deviceId: canonical,
            remoteName: 'Living Room AC',
            commandName: 'ac_cool_22c_high',
            climateState: { power: 'on', mode: 'cool', tempC: 22, fan: 'high' },
            state: 'waiting',
            cleanupRequired: false,
            createdAt: '2027-01-02T00:00:00Z',
            updatedAt: '2027-01-02T00:00:01Z',
            deadlineAt: '2027-01-02T00:00:30Z',
          }],
        });
      }
      if (url.endsWith('/remotes/rem-ac/codes')) return jsonResponse({ codes: [] });
      return jsonResponse({}, 404);
    });

    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    expect(await screen.findByText(/Waiting for IR signal \(ac_cool_22c_high\)/)).toBeInTheDocument();
    expect(screen.getByText(/Cool · 22°C · High/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
  });

  it('UX02: blocks Done even with nonempty learned codes when cleanupRequired is still pending', async () => {
    const acRemote = {
      id: 'rem-ac',
      deviceId: canonical,
      name: 'Living Room AC',
      remoteType: 'ac' as const,
      createdAt: '2027-01-02T00:00:00Z',
      updatedAt: '2027-01-02T00:00:00Z',
    };
    const acCode = {
      id: 'code-1',
      remoteId: 'rem-ac',
      commandName: 'ac_cool_24c_auto',
      encodingFormat: 'wifi_system_dp_base64_v1',
      profile: 'wifi_system_dp201_202_v1',
      climateState: { power: 'on' as const, mode: 'cool' as const, tempC: 24, fan: 'auto' as const },
      createdAt: '2027-01-02T00:00:00Z',
      updatedAt: '2027-01-02T00:00:00Z',
    };
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 1, remotes: [acRemote] });
      if (url.includes('/operations?')) {
        return jsonResponse({
          operations: [{
            id: 'op-cleanup',
            deviceId: canonical,
            remoteName: 'Living Room AC',
            commandName: 'ac_cool_24c_auto',
            climateState: { power: 'on', mode: 'cool', tempC: 24, fan: 'auto' },
            state: 'failed',
            cleanupRequired: true,
            createdAt: '2027-01-02T00:00:00Z',
            updatedAt: '2027-01-02T00:00:01Z',
            deadlineAt: '2027-01-02T00:00:30Z',
          }],
        });
      }
      if (url.endsWith('/remotes/rem-ac/codes')) return jsonResponse({ codes: [acCode] });
      return jsonResponse({}, 404);
    });

    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    expect(await screen.findByText(/1 learned/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
  });
});
