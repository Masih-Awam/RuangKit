// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { AutomationsView } from '../../../src/features/automations/AutomationsView.tsx';
import { listTuyaIrCodesRequest, listTuyaIrRemotesRequest } from '../../../src/shared/infrastructure/authClient.ts';
import { createAutomationState } from '../../fixtures/automationState.ts';

vi.mock('../../../src/shared/infrastructure/authClient.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/shared/infrastructure/authClient.ts')>();
  return {
    ...actual,
    listTuyaIrRemotesRequest: vi.fn(async () => ({
      remotes: [{ id: 'irr_tv0001', deviceId: 'local-ir', name: 'Living TV', createdAt: '', updatedAt: '' }],
      remoteCount: 1,
    })),
    listTuyaIrCodesRequest: vi.fn(async () => ({
      codes: [{ id: 'irc_hdmi01', remoteId: 'irr_tv0001', commandName: 'HDMI 1',
        encodingFormat: 'wifi_system_dp_base64_v1', profile: 'wifi_system_dp201_202_v1', createdAt: '', updatedAt: '' }],
    })),
  };
});

const TRACE = '00-11111111111111111111111111111111-2222222222222222-01';

function makeProps(state = createAutomationState()) {
  return {
    state,
    token: 'token-1',
    onRunScene: vi.fn(() => 'trace-run'),
    onAddScene: vi.fn(() => 'trace-scene'),
    onUpdateScene: vi.fn(() => 'trace-scene-upd'),
    onDeleteScene: vi.fn(),
    onToggleAutomation: vi.fn(),
    onTestRunAutomation: vi.fn(),
    onAddAutomation: vi.fn(() => TRACE),
    onUpdateAutomation: vi.fn(() => TRACE),
    onDeleteAutomation: vi.fn(),
    onNotifyError: vi.fn(),
  };
}

function openNewRule(props: ReturnType<typeof makeProps>) {
  render(<AutomationsView {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  fireEvent.click(screen.getByRole('button', { name: 'New Rule' }));
  return screen.getByRole('dialog', { name: 'New rule' });
}

function actionsPane(dialog: HTMLElement): HTMLElement {
  return dialog.querySelector('[data-editor="actions"]') as HTMLElement;
}

function addControlAction(dialog: HTMLElement, targetLabel: string, functionLabel?: string, valueLabel?: string) {
  const pane = () => actionsPane(dialog);
  fireEvent.click(within(pane()).getByRole('button', { name: 'Add Action' }));
  fireEvent.click(within(pane()).getByRole('button', { name: 'Control something' }));
  fireEvent.click(within(pane()).getByRole('button', { name: targetLabel }));
  if (functionLabel) fireEvent.click(within(pane()).getByRole('button', { name: `Function ${functionLabel}` }));
  if (valueLabel) fireEvent.click(within(pane()).getByRole('button', { name: valueLabel }));
  fireEvent.click(within(pane()).getByRole('button', { name: 'Add action' }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('AutomationsView.editor - unified capability-driven rule builder', () => {
  it('selects a real readable device metric, serializes device trigger identity and shows human labels', () => {
    const props = makeProps();
    const dialog = openNewRule(props);
    fireEvent.change(within(dialog).getByLabelText('Rule name'), { target: { value: 'Cool the living room' } });

    // Unified source picker shows source first then property, room and secondary device context.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Living Room Temperature — Living Room' }));
    expect(within(dialog).getByRole('combobox', { name: 'Condition' })).toHaveTextContent('Rises above');
    fireEvent.change(within(dialog).getByLabelText('Threshold'), { target: { value: '30' } });
    addControlAction(dialog, 'Living Room Fan — Living Room', 'Power', 'Turn on');

    expect(within(dialog).getByText('When Living Room Temperature rises above 30 °C, then turn on Living Room Fan · Power.'))
      .toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save rule' }));
    expect(props.onAddAutomation).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Cool the living room',
      trigger: expect.objectContaining({
        type: 'device', sourceId: 'dev-temp', property: 'temperature', operator: '>', threshold: 30,
      }),
      action: expect.objectContaining({ type: 'device', targetId: 'dev-fan', capabilityId: 'power', value: true }),
    }));
  });

  it('selects an MCU pin through the same source picker and an eligible MCU output without read-only targets', () => {
    const props = makeProps();
    const dialog = openNewRule(props);
    fireEvent.change(within(dialog).getByLabelText('Rule name'), { target: { value: 'Fill tank' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'ESP32 V1 — Utility' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'ESP32 V1 — Water level (%) — Utility' }));
    expect(within(dialog).getByRole('combobox', { name: 'Condition' })).toHaveTextContent('Rises above');
    fireEvent.change(within(dialog).getByLabelText('Threshold'), { target: { value: '20' } });

    const pane = actionsPane(dialog);
    fireEvent.click(within(pane).getByRole('button', { name: 'Add Action' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Control something' }));
    expect(within(pane).getByRole('button', { name: 'ESP32 V1 — Utility' })).toBeInTheDocument();
    // Read-only sensors and read-only MCU pins never appear as writable targets.
    expect(within(pane).queryByRole('button', { name: 'Living Room Temperature — Living Room' })).toBeNull();
    fireEvent.click(within(pane).getByRole('button', { name: 'ESP32 V1 — Utility' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Turn on' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Add action' }));

    expect(within(dialog).getByText(/When ESP32 V1 rises above 20 %, then turn on ESP32 V1 · Pump/))
      .toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save rule' }));
    expect(props.onAddAutomation).toHaveBeenCalledWith(expect.objectContaining({
      trigger: expect.objectContaining({ type: 'virtualPin', sourceId: 'mcu-esp', pin: 'V0', property: 'V0' }),
      actions: [expect.objectContaining({ type: 'virtualPin', targetId: 'mcu-esp', pin: 'D1', capabilityId: 'D1', value: true })],
    }));
  });

  it('exposes distinct multi-gang endpoints and multiple ordered independent actions', () => {
    const props = makeProps();
    const dialog = openNewRule(props);
    fireEvent.change(within(dialog).getByLabelText('Rule name'), { target: { value: 'Two gangs' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Dual Relay — Bedroom' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Dual Relay — Gang 1 Power — Bedroom' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turns off' }));
    addControlAction(dialog, 'Dual Relay — Bedroom', 'Gang 1 Power', 'Turn off');
    addControlAction(dialog, 'Dual Relay — Bedroom', 'Gang 2 Power', 'Turn on');
    const pane = actionsPane(dialog);
    fireEvent.click(within(pane).getByRole('button', { name: 'Add Action' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Control something' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Dual Relay — Bedroom' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Function Gang 1 · Brightness' }));
    fireEvent.change(within(pane).getByLabelText('Function value'), { target: { value: '40' } });
    fireEvent.click(within(pane).getByRole('button', { name: 'Add action' }));

    const items = within(dialog).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Turn off Dual Relay · Gang 1 Power');
    expect(items[1]).toHaveTextContent('Turn on Dual Relay · Gang 2 Power');
    expect(items[2]).toHaveTextContent('Set Dual Relay · Gang 1 · Brightness to 40 %');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save rule' }));
    expect(props.onAddAutomation).toHaveBeenCalledWith(expect.objectContaining({
      actions: [
        expect.objectContaining({ capabilityId: 'power', endpoint: '1', value: false }),
        expect.objectContaining({ capabilityId: 'power', endpoint: '2', value: true }),
        expect.objectContaining({ capabilityId: 'brightness', endpoint: '0', value: 40 }),
      ],
    }));
  });

  it('reveals only schedule fields for time triggers and serializes actual IANA timezone', () => {
    const props = makeProps();
    const dialog = openNewRule(props);
    fireEvent.change(within(dialog).getByLabelText('Rule name'), { target: { value: 'Evening' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'At a specific time' }));
    expect(within(dialog).queryByLabelText('Search sources')).toBeNull();
    expect(within(dialog).getByLabelText('Schedule time')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Schedule time'), { target: { value: '18:00' } });
    for (const day of ['Sun', 'Mon', 'Wed', 'Fri', 'Sat']) {
      fireEvent.click(within(dialog).getByRole('button', { name: `Day ${day}` }));
    }
    fireEvent.change(within(dialog).getByLabelText('Timezone'), { target: { value: 'Asia/Jakarta' } });
    const pane = actionsPane(dialog);
    fireEvent.click(within(pane).getByRole('button', { name: 'Add Action' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Run a scene' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Scene Evening Lights' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Add action' }));

    expect(within(dialog).getByText('When Tue, Thu at 18:00, then run Evening Lights.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save rule' }));
    expect(props.onAddAutomation).toHaveBeenCalledWith(expect.objectContaining({
      trigger: expect.objectContaining({
        type: 'schedule',
        schedule: { time: '18:00', days: [2, 4], timeZone: 'Asia/Jakarta' },
      }),
      actions: [expect.objectContaining({ type: 'scene', targetId: 'scn-evening' })],
    }));
  });

  it('lists saved IR remotes/codes only on explicit picker opening and serializes stable IDs', async () => {
    const props = makeProps();
    const dialog = openNewRule(props);
    fireEvent.change(within(dialog).getByLabelText('Rule name'), { target: { value: 'TV HDMI' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Living Room Temperature — Living Room' }));
    expect(listTuyaIrRemotesRequest).not.toHaveBeenCalled();

    const pane = actionsPane(dialog);
    fireEvent.click(within(pane).getByRole('button', { name: 'Add Action' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Send an IR command' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Living IR Blaster — Living Room' }));
    expect(listTuyaIrRemotesRequest).toHaveBeenCalledWith('token-1', 'core-1', 'local-ir');
    fireEvent.click(await within(pane).findByRole('button', { name: 'Living TV' }));
    expect(listTuyaIrCodesRequest).toHaveBeenCalledWith('token-1', 'core-1', 'irr_tv0001');
    fireEvent.click(await within(pane).findByRole('button', { name: 'HDMI 1' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Add action' }));
    expect(within(dialog).getByText('When Living Room Temperature rises above 30 °C, then send Living TV · HDMI 1.'))
      .toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save rule' }));
    expect(props.onAddAutomation).toHaveBeenCalledWith(expect.objectContaining({
      actions: [expect.objectContaining({
        type: 'ir', targetId: 'dev-ir', remoteId: 'irr_tv0001', codeId: 'irc_hdmi01', value: 'press',
      })],
    }));
  });

  it('round-trips saved rule edit, preserves selection across search, and keeps draft on correlated rejection', () => {
    const props = makeProps();
    const { rerender, unmount } = render(<AutomationsView {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Cool the living room' }));
    let dialog = screen.getByRole('dialog', { name: 'Edit rule' });
    expect(within(dialog).getByText('Selected: Living Room Temperature — Living Room — Temperature'))
      .toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Search sources'), { target: { value: 'Pump' } });
    expect(within(dialog).getByText('Selected: Living Room Temperature — Living Room — Temperature'))
      .toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Search sources'), { target: { value: '' } });
    fireEvent.change(within(dialog).getByLabelText('Rule name'), { target: { value: 'Cool v2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save rule' }));
    expect(props.onUpdateAutomation).toHaveBeenCalledWith('aut-cool', expect.objectContaining({ name: 'Cool v2' }));

    const okResult = { seq: 1, action: 'automation:update' as const, traceparent: TRACE, ok: true };
    rerender(<AutomationsView {...props} commandResult={okResult} />);
    expect(screen.queryByRole('dialog', { name: 'Edit rule' })).toBeNull();

    // Correlated rejection keeps the draft and displays actionable feedback.
    unmount();
    const badProps = makeProps();
    badProps.onAddAutomation.mockReturnValue('00-bad00000000000000000000000000000-2222222222222222-01');
    const view = render(<AutomationsView {...badProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.click(screen.getByRole('button', { name: 'New Rule' }));
    dialog = screen.getByRole('dialog', { name: 'New rule' });
    fireEvent.change(within(dialog).getByLabelText('Rule name'), { target: { value: 'Draft kept' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Living Room Temperature — Living Room' }));
    addControlAction(dialog, 'Living Room Fan — Living Room', 'Power', 'Turn on');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save rule' }));
    const errResult = {
      seq: 1, action: 'automation:add' as const,
      traceparent: '00-bad00000000000000000000000000000-2222222222222222-01',
      ok: false, problem: { type: 'x', title: 'Invalid', status: 422, detail: 'Choose a valid function.' },
    };
    view.rerender(<AutomationsView {...badProps} commandResult={errResult} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a valid function.');
    expect(screen.getByLabelText('Rule name')).toHaveValue('Draft kept');
  });

  it('reports a missing saved source honestly without silently retargeting another device', () => {
    const props = makeProps();
    const base = createAutomationState();
    const { rerender, unmount } = render(<AutomationsView {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Cool the living room' }));
    const stateWithoutSource = createAutomationState({ devices: base.devices.filter((d) => d.id !== 'dev-temp') });
    rerender(<AutomationsView {...props} state={stateWithoutSource} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Cool the living room' }));
    expect(screen.getByRole('alert')).toHaveTextContent('saved source is no longer available');
    expect(screen.queryByText(/Selected:/)).toBeNull();
  });
});
