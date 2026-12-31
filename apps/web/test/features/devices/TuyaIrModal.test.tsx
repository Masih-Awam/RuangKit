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

const remote = {
  id: 'rem-1', deviceId: 'dev-1', name: 'AC', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};
const code = {
  id: 'code-1', remoteId: 'rem-1', commandName: 'Power', encodingFormat: 'wifi_system_dp_base64_v1',
  profile: 'wifi_system_dp201_202_v1', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};

describe('TuyaIrModal', () => {
  beforeEach(() => vi.spyOn(globalThis, 'fetch'));
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('lists remotes/codes, performs canonical press playback and surfaces busy errors', async () => {
    let sendCount = 0;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/remotes?deviceId=dev-1')) return jsonResponse({ remoteCount: 1, remotes: [remote] });
      if (url.endsWith('/remotes/rem-1/codes')) return jsonResponse({ codes: [code] });
      if (url.endsWith('/codes/code-1/send') && method === 'POST') {
        sendCount += 1;
        expect(JSON.parse(String(init?.body))).toMatchObject({ value: 'press' });
        if (sendCount === 1) {
          return jsonResponse({
            id: 'cmd-1', deviceId: 'dev-1', requestId: 'r', capability: 'ir_code_1', value: 'press',
            status: 'accepted', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-01T00:01:00Z',
          });
        }
        return jsonResponse({ status: 409, title: 'IR busy', detail: 'TUYA_IR_SESSION_BUSY', traceId: 'trace-1' }, 409);
      }
      return jsonResponse({}, 404);
    });
    const onClose = vi.fn();
    render(<TuyaIrModal token="tok" coreId="core-1" device={{ id: 'dev-1', name: 'AC Blaster', tuyaMode: 'local' }} onClose={onClose} />);
    expect(await screen.findByText('AC')).toBeInTheDocument();
    expect(await screen.findByText('Power')).toBeInTheDocument();
    expect(screen.getByText(/independent from Tuya Cloud/)).toBeInTheDocument();
    expect(String(vi.mocked(globalThis.fetch).mock.calls[0]?.[0])).toContain('/api/cores/core-1/tuya/ir/remotes?deviceId=dev-1');

    fireEvent.click(screen.getByRole('button', { name: 'Press Power' }));
    expect(await screen.findByText('Command cmd-1: accepted')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Press Power' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/IR busy.*TUYA_IR_SESSION_BUSY/);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('starts learn, polls status, exposes cancel and remediation when cleanup is pending', async () => {
    let polls = 0;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/remotes?deviceId=dev-1')) return jsonResponse({ remoteCount: 0, remotes: [] });
      if (url.endsWith('/learn') && method === 'POST') {
        expect(JSON.parse(String(init?.body))).toMatchObject({ deviceId: 'dev-1', remote: 'AC', command: 'Power' });
        return jsonResponse({
          id: 'op-1', deviceId: 'dev-1', remoteName: 'AC', commandName: 'Power', state: 'waiting',
          cleanupRequired: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', deadlineAt: '2026-01-01T00:00:30Z',
        });
      }
      if (url.endsWith('/operations/op-1') && method === 'GET') {
        polls += 1;
        return jsonResponse({
          id: 'op-1', deviceId: 'dev-1', remoteName: 'AC', commandName: 'Power', state: 'completed',
          cleanupRequired: true, errorCode: 'TUYA_IR_CLEANUP_FAILED', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z', deadlineAt: '2026-01-01T00:00:30Z',
        });
      }
      if (url.endsWith('/operations/op-1/remediate') && method === 'POST') {
        return jsonResponse({
          id: 'op-1', deviceId: 'dev-1', remoteName: 'AC', commandName: 'Power', state: 'completed',
          cleanupRequired: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:02Z', deadlineAt: '2026-01-01T00:00:30Z',
        });
      }
      return jsonResponse({}, 404);
    });
    render(<TuyaIrModal token="tok" coreId="core-1" device={{ id: 'dev-1', name: 'AC Blaster', tuyaMode: 'local' }} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByLabelText('Learn remote')).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('Learn remote'), { target: { value: 'AC' } });
    fireEvent.change(screen.getByLabelText('Learn command'), { target: { value: 'Power' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start learn' }));
    expect(await screen.findByText(/Operation op-1/)).toHaveTextContent(/waiting/);
    expect(screen.getByRole('button', { name: 'Cancel learn' })).toBeInTheDocument();
    await waitFor(() => expect(polls).toBeGreaterThan(0), { timeout: 2000 });
    expect(await screen.findByText(/Cleanup required for AC/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry cleanup' }));
    await waitFor(() => expect(screen.queryByText(/Cleanup required for AC/)).toBeNull());
  });
});
