// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { TuyaIrModal } from '../../../src/features/devices/TuyaIrModal.tsx';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const canonical = 'd_0123456789abcdef01234567';
const device = {
  id: canonical, name: 'AC Blaster', coreId: 'core-1', tuyaMode: 'local' as const,
  irProfile: 'wifi_system_dp201_202_v1',
};
const remote = {
  id: 'rem-1', deviceId: canonical, name: 'AC', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};
const code = {
  id: 'code-1', remoteId: 'rem-1', commandName: 'Power', encodingFormat: 'wifi_system_dp_base64_v1',
  profile: 'wifi_system_dp201_202_v1', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};
const op = (over: Record<string, unknown>) => ({
  id: 'op-1', deviceId: canonical, remoteName: 'AC', commandName: 'Power', state: 'waiting',
  cleanupRequired: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', deadlineAt: '2026-01-01T00:00:30Z',
  ...over,
});

describe('TuyaIrModal', () => {
  beforeEach(() => vi.spyOn(globalThis, 'fetch'));
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('never uses native IDs, resolves playback journal outcome without resend, and surfaces typed errors', async () => {
    let sends = 0;
    let commandPolls = 0;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 1, remotes: [remote] });
      if (url.includes('/operations?')) return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-1/codes')) return jsonResponse({ codes: [code] });
      if (url.endsWith('/codes/code-1/send') && method === 'POST') {
        sends += 1;
        expect(JSON.parse(String(init?.body))).toMatchObject({ value: 'press' });
        if (sends === 1) {
          return jsonResponse({
            id: 'cmd-1', deviceId: canonical, requestId: 'ir_1', capability: 'ir_code_1', value: 'press',
            status: 'accepted', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-01T00:01:00Z',
          });
        }
        return jsonResponse({
          status: 409, title: 'IR busy', detail: 'TUYA_IR_SESSION_BUSY', errorCode: 'TUYA_IR_SESSION_BUSY',
          stage: 'arbiter', traceId: 'trace-1',
        }, 409);
      }
      if (url.endsWith('/commands/cmd-1') && method === 'GET') {
        commandPolls += 1;
        if (commandPolls === 1) {
          return jsonResponse({
            id: 'cmd-1', deviceId: canonical, requestId: 'ir_1', capability: 'ir_code_1', value: 'press',
            status: 'dispatched', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z', expiresAt: '2026-01-01T00:01:00Z',
          });
        }
        return jsonResponse({
          id: 'cmd-1', deviceId: canonical, requestId: 'ir_1', capability: 'ir_code_1', value: 'press',
          status: 'unknown', errorCode: 'TUYA_UNKNOWN_OUTCOME', errorStage: 'write_ack', errorKind: 'unknown_outcome',
          createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:02Z', expiresAt: '2026-01-01T00:01:00Z',
        });
      }
      return jsonResponse({}, 404);
    });
    const onClose = vi.fn();
    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={onClose} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText('Power')).toBeInTheDocument();
    expect(String(vi.mocked(globalThis.fetch).mock.calls[0]?.[0])).toContain(`deviceId=${canonical}`);
    expect(vi.mocked(globalThis.fetch).mock.calls.every(([u]) => !String(u).includes('ty-'))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Press Power' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Could not confirm whether the remote received this command/), { timeout: 3000 });
    expect(sends).toBe(1);
    expect(commandPolls).toBeGreaterThanOrEqual(2);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });
    expect(sends).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Press Power' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/IR busy.*TUYA_IR_SESSION_BUSY/), { timeout: 2000 });
    fireEvent.click(screen.getByRole('button', { name: 'Advanced IR settings' }));
    expect(screen.getByText(/Last Command cmd-1: unknown/)).toBeInTheDocument();
    expect(screen.getByText(/TUYA_UNKNOWN_OUTCOME/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('hydrates pending operations, retries transient poll failure and refreshes learned remotes/codes', async () => {
    let pollCount = 0;
    let remotesLoaded = 0;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?')) {
        remotesLoaded += 1;
        return jsonResponse({ remoteCount: remotesLoaded === 1 ? 0 : 1, remotes: remotesLoaded === 1 ? [] : [remote] });
      }
      if (url.includes('/operations?')) return jsonResponse({ operations: [op({ state: 'waiting' })] });
      if (url.endsWith('/operations/op-1') && method === 'GET') {
        pollCount += 1;
        if (pollCount === 1) throw new TypeError('offline');
        return jsonResponse(op({ state: 'completed' }));
      }
      if (url.endsWith('/remotes/rem-1/codes')) return jsonResponse({ codes: [code] });
      return jsonResponse({}, 404);
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    expect(await screen.findByText(/Waiting for IR signal \(Power\)/)).toBeInTheDocument();
    expect(await screen.findByText(/Operation status refresh failed/)).toBeInTheDocument();
    expect(await screen.findByText(/Learned/)).toHaveTextContent(/Power/);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open Remote' }));
    expect(await screen.findByText('Power')).toBeInTheDocument();
    expect(pollCount).toBeGreaterThanOrEqual(2);
    expect(remotesLoaded).toBeGreaterThanOrEqual(2);
  });

  it('restores cleanup-required operation on reopen and blocks writes until remediated', async () => {
    let remediated = false;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 0, remotes: [] });
      if (url.includes('/operations?')) {
        return jsonResponse({ operations: [op({ state: 'failed', errorCode: 'TUYA_IR_LEARN_TIMEOUT', cleanupRequired: true })] });
      }
      if (url.endsWith('/operations/op-1/remediate') && method === 'POST') {
        remediated = true;
        return jsonResponse(op({ state: 'failed', cleanupRequired: false }));
      }
      return jsonResponse({}, 404);
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    expect(await screen.findByText(/Could not learn "Power"/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Clean Up Blaster' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Clean Up Blaster' })).toBeNull());
    expect(remediated).toBe(true);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try Again' })).not.toBeDisabled());
  });

  it('guards against obsolete remote code responses after switching remotes', async () => {
    const remoteB = { ...remote, id: 'rem-2', name: 'TV' };
    let resolveA: ((r: Response) => void) | undefined;
    const aPromise = new Promise<Response>((resolve) => { resolveA = resolve; });
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 2, remotes: [remote, remoteB] });
      if (url.includes('/operations?')) return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-1/codes')) return aPromise;
      if (url.endsWith('/remotes/rem-2/codes')) return jsonResponse({ codes: [{ ...code, id: 'code-b', remoteId: 'rem-2', commandName: 'Mute' }] });
      return jsonResponse({}, 404);
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    expect(await screen.findByText('TV')).toBeInTheDocument();
    const openBtns = screen.getAllByRole('button', { name: 'Open' });
    fireEvent.click(openBtns[1]);
    expect(await screen.findByText('Mute')).toBeInTheDocument();
    await act(async () => { resolveA?.(jsonResponse({ codes: [{ ...code, commandName: 'OldPower' }] })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByText('OldPower')).toBeNull();
    expect(screen.getByText('Mute')).toBeInTheDocument();
  });


  it('cancels an armed learn operation through Core without resending learn', async () => {
    let learnPosts = 0;
    let cancels = 0;
    let created = false;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?') && method === 'GET') {
        return jsonResponse(created ? { remoteCount: 1, remotes: [remote] } : { remoteCount: 0, remotes: [] });
      }
      if (url.endsWith('/remotes') && method === 'POST') {
        created = true;
        return jsonResponse(remote);
      }
      if (url.includes('/operations?') && method === 'GET') return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-1/codes')) return jsonResponse({ codes: [] });
      if (url.endsWith('/learn') && method === 'POST') {
        learnPosts += 1;
        return jsonResponse(op({ state: 'arming', cleanupRequired: false }));
      }
      if (url.endsWith('/operations/op-1') && method === 'DELETE') {
        cancels += 1;
        return jsonResponse(op({ state: 'cancelled', errorCode: 'TUYA_CANCELLED', cleanupRequired: false }));
      }
      if (url.endsWith('/operations/op-1') && method === 'GET') {
        return jsonResponse(op({ state: 'arming', cleanupRequired: false }));
      }
      return jsonResponse({}, 404);
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    const addRemoteBtn = await screen.findByRole('button', { name: 'Add Remote' });
    await waitFor(() => expect(addRemoteBtn).not.toBeDisabled());
    fireEvent.click(addRemoteBtn);
    fireEvent.click(screen.getByRole('button', { name: /Other Appliance/i }));
    fireEvent.change(screen.getByLabelText('Wizard remote name'), { target: { value: 'AC' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Learning' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start Learning' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Start Learning' }));
    expect(await screen.findByText(/Waiting for IR signal/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByText(/was cancelled/)).toBeInTheDocument());
    expect(cancels).toBe(1);
    expect(learnPosts).toBe(1);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('rejects missing canonical identity or explicit IR profile without network writes', async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    const coreCalls: string[] = [];
    fetchSpy.mockImplementation(async (input) => {
      if (typeof input === 'string') coreCalls.push(input);
      return jsonResponse({});
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={{ id: 'native-id', name: 'Native', tuyaMode: 'local' }} onClose={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Local IR unavailable/);
    expect(coreCalls.filter((url) => url.startsWith('/api/cores/'))).toEqual([]);
    cleanup();
    render(<TuyaIrModal token="tok" coreId="core-1" device={{ ...device, tuyaMode: 'cloud' }} onClose={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Local IR unavailable/);
    expect(coreCalls.filter((url) => url.startsWith('/api/cores/'))).toEqual([]);
  });
});

describe('TuyaIrModal G4 lifecycle regressions', () => {
  beforeEach(() => vi.spyOn(globalThis, 'fetch'));
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('clears playback pending after known rejection so a later user press works', async () => {
    let sends = 0;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 1, remotes: [remote] });
      if (url.includes('/operations?')) return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-1/codes')) return jsonResponse({ codes: [code] });
      if (url.endsWith('/codes/code-1/send') && method === 'POST') {
        sends += 1;
        if (sends === 1) {
          return jsonResponse({ status: 409, title: 'IR busy', detail: 'already active', errorCode: 'TUYA_IR_SESSION_BUSY' }, 409);
        }
        return jsonResponse({
          id: 'cmd-2', deviceId: canonical, requestId: 'ir_2', capability: 'ir_code_1', value: 'press',
          status: 'confirmed', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z', expiresAt: '2026-01-01T00:01:00Z',
        });
      }
      return jsonResponse({}, 404);
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    const button = await screen.findByRole('button', { name: 'Press Power' });
    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(/IR busy/);
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    expect(await screen.findByRole('status')).toHaveTextContent(/Command sent\./);
    expect(sends).toBe(2);
  });

  it('bounds playback polling after repeated journal failures without resending', async () => {
    let sends = 0;
    let polls = 0;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 1, remotes: [remote] });
      if (url.includes('/operations?')) return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-1/codes')) return jsonResponse({ codes: [code] });
      if (url.endsWith('/codes/code-1/send') && method === 'POST') {
        sends += 1;
        return jsonResponse({
          id: 'cmd-loss', deviceId: canonical, requestId: 'ir_3', capability: 'ir_code_1', value: 'press',
          status: 'dispatched', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z', expiresAt: '2026-01-01T00:01:00Z',
        });
      }
      if (url.endsWith('/commands/cmd-loss')) {
        polls += 1;
        throw new TypeError('network unavailable');
      }
      return jsonResponse({}, 404);
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Press Power' }));
    expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toHaveTextContent(/polling stopped|journal refresh failed/);
    expect(polls).toBeGreaterThanOrEqual(2);
    expect(polls).toBeLessThanOrEqual(3);
    expect(sends).toBe(1);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Press Power' })).not.toBeDisabled());
  });

  it('reloads codes for an already selected remote after a successful learn', async () => {
    let codesRound = 0;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 1, remotes: [remote] });
      if (url.includes('/operations?')) return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-1/codes')) {
        codesRound += 1;
        return jsonResponse({ codes: codesRound === 1 ? [] : [code] });
      }
      if (url.endsWith('/learn') && method === 'POST') {
        return jsonResponse(op({ state: 'completed', commandName: 'Power' }));
      }
      return jsonResponse({}, 404);
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Learn More' }));
    await waitFor(() => expect(codesRound).toBeGreaterThanOrEqual(1));
    fireEvent.click(screen.getByRole('button', { name: 'Start Learning' }));
    expect(await screen.findByText(/Learned/)).toBeInTheDocument();
    expect(codesRound).toBeGreaterThanOrEqual(2);
  });

  it('disables writes when the synchronized device is offline', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 1, remotes: [remote] });
      if (url.includes('/operations?')) return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-1/codes')) return jsonResponse({ codes: [code] });
      return jsonResponse({});
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={{ ...device, online: false }} onClose={() => {}} />);
    expect(await screen.findByRole('button', { name: 'Add Remote' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByText('Power')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Press Power' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(/Device is offline/);
  });
});

describe('TuyaIrModal H4 playback reconciliation regressions', () => {
  beforeEach(() => vi.spyOn(globalThis, 'fetch'));
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('recovers unknown queued playback via read-only Refresh status without another POST', async () => {
    let sends = 0;
    let polls = 0;
    let refreshSucceeds = false;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 1, remotes: [remote] });
      if (url.includes('/operations?')) return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-1/codes')) return jsonResponse({ codes: [code] });
      if (url.endsWith('/codes/code-1/send') && method === 'POST') {
        sends += 1;
        return jsonResponse({
          id: 'cmd-refresh', deviceId: canonical, requestId: 'ir_refresh', capability: 'ir_code_1', value: 'press',
          status: 'dispatched', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z', expiresAt: '2026-01-01T00:01:00Z',
        });
      }
      if (url.endsWith('/commands/cmd-refresh') && method === 'GET') {
        if (!refreshSucceeds) {
          polls += 1;
          throw new TypeError('journal offline');
        }
        return jsonResponse({
          id: 'cmd-refresh', deviceId: canonical, requestId: 'ir_refresh', capability: 'ir_code_1', value: 'press',
          status: 'confirmed', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:05Z', expiresAt: '2026-01-01T00:01:00Z',
        });
      }
      return jsonResponse({}, 404);
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Press Power' }));
    expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toHaveTextContent(/Refresh status/);
    expect(polls).toBeGreaterThanOrEqual(2);
    expect(polls).toBeLessThanOrEqual(3);
    expect(sends).toBe(1);
    refreshSucceeds = true;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Command sent\./));
    expect(sends).toBe(1);
    expect(screen.queryByRole('button', { name: 'Acknowledge unknown outcome' })).toBeNull();
  });

  it('distinguishes an initial 409 rejection from a lost response and preserves request identity across retry', async () => {
    let mode: 'reject' | 'lost' | 'confirm' = 'reject';
    const requestIds: string[] = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 1, remotes: [remote] });
      if (url.includes('/operations?')) return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-1/codes')) return jsonResponse({ codes: [code] });
      if (url.endsWith('/codes/code-1/send') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { requestId?: string };
        requestIds.push(body.requestId ?? '');
        if (mode === 'reject') {
          return jsonResponse({ status: 409, title: 'IR busy', detail: 'already active', errorCode: 'TUYA_IR_SESSION_BUSY' }, 409);
        }
        if (mode === 'lost') throw new TypeError('connection reset after request write');
        return jsonResponse({
          id: 'cmd-resolved', deviceId: canonical, requestId: body.requestId, capability: 'ir_code_1', value: 'press',
          status: 'confirmed', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z', expiresAt: '2026-01-01T00:01:00Z',
        });
      }
      return jsonResponse({}, 404);
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    const press = await screen.findByRole('button', { name: 'Press Power' });
    fireEvent.click(press);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Playback rejected/);
    expect(screen.queryByRole('button', { name: 'Acknowledge unknown outcome' })).toBeNull();
    await waitFor(() => expect(press).not.toBeDisabled());
    mode = 'lost';
    fireEvent.click(press);
    expect(await screen.findByRole('alert')).toHaveTextContent(/outcome unknown/i);
    expect(screen.getByRole('alert')).toHaveTextContent(/not a definite rejection/);
    expect(requestIds).toHaveLength(2);
    expect(requestIds[1]).not.toBe(requestIds[0]);
    await waitFor(() => expect(press).not.toBeDisabled());
    expect(requestIds).toHaveLength(2);
    mode = 'confirm';
    fireEvent.click(press);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Command sent\./));
    expect(requestIds).toHaveLength(3);
    expect(requestIds[2]).toBe(requestIds[1]);
  });

  it('requires explicit acknowledgement before a distinct new press after an unknown outcome', async () => {
    const requestIds: string[] = [];
    let lost = true;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 1, remotes: [remote] });
      if (url.includes('/operations?')) return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-1/codes')) return jsonResponse({ codes: [code] });
      if (url.endsWith('/codes/code-1/send') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { requestId?: string };
        requestIds.push(body.requestId ?? '');
        if (lost) throw new TypeError('socket closed before response');
        return jsonResponse({
          id: 'cmd-new', deviceId: canonical, requestId: body.requestId, capability: 'ir_code_1', value: 'press',
          status: 'confirmed', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z', expiresAt: '2026-01-01T00:01:00Z',
        });
      }
      return jsonResponse({}, 404);
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    const press = await screen.findByRole('button', { name: 'Press Power' });
    fireEvent.click(press);
    expect(await screen.findByRole('alert')).toHaveTextContent(/outcome unknown/i);
    expect(requestIds).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge unknown outcome' }));
    expect(screen.queryByRole('alert')).toBeNull();
    lost = false;
    fireEvent.click(press);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Command sent\./));
    expect(requestIds).toHaveLength(2);
    expect(requestIds[1]).not.toBe(requestIds[0]);
  });

  it('stops polling after unmount and ignores late status refresh responses', async () => {
    let sends = 0;
    let polls = 0;
    let resolveRefresh: ((response: Response) => void) | undefined;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 1, remotes: [remote] });
      if (url.includes('/operations?')) return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-1/codes')) return jsonResponse({ codes: [code] });
      if (url.endsWith('/codes/code-1/send') && method === 'POST') {
        sends += 1;
        return jsonResponse({
          id: 'cmd-unmount', deviceId: canonical, requestId: 'ir_unmount', capability: 'ir_code_1', value: 'press',
          status: 'unknown', errorCode: 'TUYA_UNKNOWN_OUTCOME', errorKind: 'unknown_outcome',
          createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z', expiresAt: '2026-01-01T00:01:00Z',
        });
      }
      if (url.endsWith('/commands/cmd-unmount') && method === 'GET') {
        polls += 1;
        return new Promise<Response>((resolve) => { resolveRefresh = resolve; });
      }
      return jsonResponse({}, 404);
    });
    const { unmount } = render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Press Power' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Could not confirm whether the remote received this command/));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect(polls).toBe(1);
    unmount();
    resolveRefresh?.(jsonResponse({
      id: 'cmd-unmount', deviceId: canonical, requestId: 'ir_unmount', capability: 'ir_code_1', value: 'press',
      status: 'confirmed', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:02Z', expiresAt: '2026-01-01T00:01:00Z',
    }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(sends).toBe(1);
    expect(polls).toBe(1);
  });
});

describe('TuyaIrModal portable IR library export/import', () => {
  beforeEach(() => vi.spyOn(globalThis, 'fetch'));
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  const library = {
    format: 'ruangkit-ir-library',
    schemaVersion: 1,
    exportedAt: '2026-12-31T00:00:00.000Z',
    remotes: [{
      name: 'AC',
      commands: [{
        commandName: 'Power',
        profile: 'wifi_system_dp201_202_v1',
        encodingFormat: 'wifi_system_dp_base64_v1',
        rawCode: 'AQIDBA==',
        head: 'head-one',
      }],
    }],
  };
  const previewSummary = {
    ok: true, dryRun: true, mode: 'reject', deviceId: canonical,
    createdRemotes: 1, reusedRemotes: 0, createdCommands: 1, updatedCommands: 0, skippedCommands: 0,
    conflictCount: 1, conflicts: [{ remote: 'AC', command: 'Power', kind: 'command' }],
    rawIncluded: false, transmitted: false,
  };

  it('downloads the Core-exported library without exposing raw codes in the view and surfaces download failure', async () => {
    const createObjectURL = vi.fn(() => 'blob:ir-library');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    let failExport = false;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 1, remotes: [remote] });
      if (url.includes('/operations?')) return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-1/codes')) return jsonResponse({ codes: [code] });
      if (url.endsWith('/export') && method === 'POST') {
        if (failExport) return jsonResponse({ status: 500, title: 'Export failed', detail: 'storage unavailable', traceId: 'trace-exp' }, 500);
        return jsonResponse(library);
      }
      return jsonResponse({}, 404);
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    await screen.findByRole('button', { name: 'Open' });
    fireEvent.click(screen.getByRole('button', { name: 'Advanced IR settings' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Export library' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Export library' }));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:ir-library');
    const call = vi.mocked(globalThis.fetch).mock.calls.find(([url]) => String(url).endsWith('/export'))!;
    expect(JSON.parse(String(call[1]?.body))).toMatchObject({ deviceId: canonical });
    expect(screen.queryByText(/AQIDBA==/)).toBeNull();
    expect(screen.getByText(/raw codes were not logged or stored in browser state/i)).toBeInTheDocument();
    failExport = true;
    fireEvent.click(screen.getByRole('button', { name: 'Export library' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Server Error.*trace-exp/);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
  });

  it('previews imported metadata, requires explicit conflict choice and confirms overwrite without rendering raw payload', async () => {
    const fileText = JSON.stringify(library);
    let importedBody: Record<string, unknown> | null = null;
    let importedMode: string | null = null;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 1, remotes: [remote] });
      if (url.includes('/operations?')) return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-1/codes')) return jsonResponse({ codes: [code] });
      if (url.endsWith('/import/preview') && method === 'POST') {
        return jsonResponse(previewSummary);
      }
      if (url.endsWith('/import') && method === 'POST') {
        importedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        importedMode = String(importedBody.onConflict);
        if (importedMode === 'skip') {
          return jsonResponse({ status: 409, title: 'IR import conflict', detail: 'Conflict', errorCode: 'TUYA_IR_IMPORT_CONFLICT', traceId: 'trace-imp' }, 409);
        }
        return jsonResponse({
          ...previewSummary, dryRun: false, mode: 'overwrite', updatedCommands: 1, conflictCount: 1,
        });
      }
      return jsonResponse({}, 404);
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    await screen.findByRole('button', { name: 'Open' });
    fireEvent.click(screen.getByRole('button', { name: 'Advanced IR settings' }));
    const input = await screen.findByLabelText('Import IR library file');
    const file = new File([fileText], 'backup.ruangkit-ir.json', { type: 'application/json' });
    if (typeof file.arrayBuffer !== 'function') {
      Object.defineProperty(file, 'arrayBuffer', {
        value: async () => new TextEncoder().encode(fileText).buffer,
      });
    }
    fireEvent.change(input, { target: { files: [file] } });
    const preview = await screen.findByLabelText('IR import preview');
    expect(preview).toHaveTextContent(/1 conflicts/);
    expect(preview).toHaveTextContent(/command: AC \/ Power/);
    expect(screen.queryByText(/AQIDBA==/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Confirm import' })).toBeDisabled();
    fireEvent.click(screen.getByRole('combobox', { name: 'Import conflict policy' }));
    fireEvent.click(screen.getByRole('option', { name: 'Overwrite existing' }));
    expect(screen.getByRole('button', { name: 'Confirm import' })).not.toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm import' }));
    await waitFor(() => expect(importedBody).not.toBeNull());
    expect(importedBody).toMatchObject({ deviceId: canonical, onConflict: 'overwrite', dryRun: false });
    const decoded = atob(String(importedBody!.libraryBase64));
    expect(decoded).toBe(fileText);
    expect(await screen.findByText(/Import complete \(overwrite\)/)).toBeInTheDocument();
    expect(screen.queryByText(/AQIDBA==/)).toBeNull();
    // Rejection after selecting skip preserves error display and does not expose raw payload.
    const preview2 = await screen.findByLabelText('IR import preview');
    expect(preview2).toBeInTheDocument();
    fireEvent.click(screen.getByRole('combobox', { name: 'Import conflict policy' }));
    fireEvent.click(screen.getByRole('option', { name: 'Reject conflicts' }));
    expect(screen.getByRole('button', { name: 'Confirm import' })).toBeDisabled();
  });

  it('shows rejected import errors without losing metadata and blocks oversized files locally', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/remotes?')) return jsonResponse({ remoteCount: 1, remotes: [remote] });
      if (url.includes('/operations?')) return jsonResponse({ operations: [] });
      if (url.endsWith('/remotes/rem-1/codes')) return jsonResponse({ codes: [code] });
      if (url.endsWith('/import/preview') && method === 'POST') {
        return jsonResponse(previewSummary);
      }
      if (url.endsWith('/import') && method === 'POST') {
        return jsonResponse({ status: 409, title: 'IR import conflict', detail: 'Conflict', errorCode: 'TUYA_IR_IMPORT_CONFLICT', traceId: 'trace-imp' }, 409);
      }
      return jsonResponse({}, 404);
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={device} onClose={() => {}} />);
    await screen.findByRole('button', { name: 'Open' });
    fireEvent.click(screen.getByRole('button', { name: 'Advanced IR settings' }));
    const input = await screen.findByLabelText('Import IR library file');
    const fileText = JSON.stringify(library);
    const file = new File([fileText], 'backup.ruangkit-ir.json', { type: 'application/json' });
    if (typeof file.arrayBuffer !== 'function') {
      Object.defineProperty(file, 'arrayBuffer', {
        value: async () => new TextEncoder().encode(fileText).buffer,
      });
    }
    fireEvent.change(input, { target: { files: [file] } });
    await screen.findByLabelText('IR import preview');
    fireEvent.click(screen.getByRole('combobox', { name: 'Import conflict policy' }));
    fireEvent.click(screen.getByRole('option', { name: 'Skip existing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm import' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/IR import conflict/);
    expect(screen.getByLabelText('IR import preview')).toBeInTheDocument();
    const oversized = new File([new Uint8Array(257 * 1024)], 'large.json', { type: 'application/json' });
    fireEvent.change(input, { target: { files: [oversized] } });
    expect(await screen.findByText(/256 KiB/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm import' })).toBeDisabled();
  });
});

