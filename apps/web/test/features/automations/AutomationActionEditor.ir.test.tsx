// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { AutomationsView } from '../../../src/features/automations/AutomationsView.tsx';
import { listTuyaIrCodesRequest, listTuyaIrRemotesRequest } from '../../../src/shared/infrastructure/authClient.ts';
import { findUiSource, listUiFunctions, listUiSources } from '../../../src/features/automations/automationCatalog.ts';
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
    state, token: 'token-1',
    onRunScene: vi.fn(() => 'trace'),
    onAddScene: vi.fn(() => TRACE),
    onUpdateScene: vi.fn(() => TRACE),
    onDeleteScene: vi.fn(),
    onToggleAutomation: vi.fn(),
    onTestRunAutomation: vi.fn(),
    onAddAutomation: vi.fn(() => TRACE),
    onUpdateAutomation: vi.fn(() => TRACE),
    onDeleteAutomation: vi.fn(),
    onNotifyError: vi.fn(),
  };
}

const irOnlyState = () => {
  const base = createAutomationState();
  return createAutomationState({
    devices: base.devices.filter((d) => d.id === 'dev-ir'),
    microcontrollers: [], scenes: [], automations: [],
  });
};

function pane(dialog: HTMLElement): HTMLElement {
  return dialog.querySelector('[data-editor="actions"]') as HTMLElement;
}

beforeEach(() => vi.clearAllMocks());

describe('AutomationActionEditor.ir - IR-only workspace and stale library responses', () => {
  it('allows adding a saved IR action to a rule when only a blaster exists', async () => {
    const props = makeProps(irOnlyState());
    render(<AutomationsView {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.click(screen.getByRole('button', { name: 'New Rule' }));
    const dialog = screen.getByRole('dialog', { name: 'New rule' });
    fireEvent.change(within(dialog).getByLabelText('Rule name'), { target: { value: 'TV HDMI' } });
    const p = pane(dialog);
    expect(within(p).getByRole('button', { name: 'Add Action' })).not.toBeDisabled();
    fireEvent.click(within(p).getByRole('button', { name: 'Add Action' }));
    fireEvent.click(within(p).getByRole('button', { name: 'Send an IR command' }));
    expect(listTuyaIrRemotesRequest).not.toHaveBeenCalled();
    fireEvent.click(within(p).getByRole('button', { name: 'Living IR Blaster — Living Room' }));
    expect(listTuyaIrRemotesRequest).toHaveBeenCalledWith('token-1', 'core-1', 'local-ir');
    fireEvent.click(await within(p).findByRole('button', { name: 'Living TV' }));
    fireEvent.click(await within(p).findByRole('button', { name: 'HDMI 1' }));
    fireEvent.click(within(p).getByRole('button', { name: 'Add action' }));
    expect(within(p).getByText('Send Living TV · HDMI 1')).toBeInTheDocument();
  });

  it('allows adding a saved IR action to a scene when only a blaster exists', async () => {
    const props = makeProps(irOnlyState());
    render(<AutomationsView {...props} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Scenes tab' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.click(screen.getByRole('button', { name: 'New Scene' }));
    const dialog = screen.getByRole('dialog', { name: 'New scene' });
    fireEvent.change(within(dialog).getByLabelText('Scene name'), { target: { value: 'TV Scene' } });
    const p = pane(dialog);
    expect(within(p).getByRole('button', { name: 'Add Action' })).not.toBeDisabled();
    fireEvent.click(within(p).getByRole('button', { name: 'Add Action' }));
    fireEvent.click(within(p).getByRole('button', { name: 'Send an IR command' }));
    fireEvent.click(within(p).getByRole('button', { name: 'Living IR Blaster — Living Room' }));
    fireEvent.click(await within(p).findByRole('button', { name: 'Living TV' }));
    fireEvent.click(await within(p).findByRole('button', { name: 'HDMI 1' }));
    fireEvent.click(within(p).getByRole('button', { name: 'Add action' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save scene' }));
    expect(props.onAddScene).toHaveBeenCalledWith(expect.objectContaining({
      actions: [expect.objectContaining({ targetType: 'ir', targetId: 'dev-ir', remoteId: 'irr_tv0001', codeId: 'irc_hdmi01' })],
    }));
  });

  it('ignores stale remotes/codes responses after the selection changes', async () => {
    let resolveFirst!: (value: { remotes: Array<{ id: string; deviceId: string; name: string; createdAt: string; updatedAt: string }>; remoteCount: number }) => void;
    vi.mocked(listTuyaIrRemotesRequest).mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }));
    const props = makeProps(irOnlyState());
    render(<AutomationsView {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.click(screen.getByRole('button', { name: 'New Rule' }));
    const dialog = screen.getByRole('dialog', { name: 'New rule' });
    const p = pane(dialog);
    fireEvent.click(within(p).getByRole('button', { name: 'Add Action' }));
    fireEvent.click(within(p).getByRole('button', { name: 'Send an IR command' }));
    fireEvent.click(within(p).getByRole('button', { name: 'Living IR Blaster — Living Room' }));
    // Selection changes before the first library response resolves.
    fireEvent.click(within(p).getByRole('button', { name: 'Control something' }));
    resolveFirst({
      remotes: [{ id: 'irr_stale', deviceId: 'local-ir', name: 'Stale Remote', createdAt: '', updatedAt: '' }],
      remoteCount: 1,
    });
    await Promise.resolve();
    expect(within(p).queryByRole('button', { name: 'Stale Remote' })).toBeNull();
  });
});

describe('AutomationActionEditor - typed enum and explicit function selection', () => {
  it('preserves numeric and boolean enum scalar types through serialization', () => {
    const base = createAutomationState();
    const enumDevice = {
      ...base.devices[1]!,
      id: 'dev-ac', name: 'Living AC',
      capabilities: [
        { id: 'power', access: 'read_write', valueType: 'boolean', deviceClass: 'switch' },
        { id: 'fan_level', access: 'read_write', valueType: 'integer', enum: [1, 2, 3] },
        { id: 'eco', access: 'read_write', valueType: 'boolean', enum: [true, false] },
      ],
    };
    const state = createAutomationState({ devices: [...base.devices, enumDevice] });
    const props = makeProps(state);
    render(<AutomationsView {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.click(screen.getByRole('button', { name: 'New Rule' }));
    const dialog = screen.getByRole('dialog', { name: 'New rule' });
    fireEvent.change(within(dialog).getByLabelText('Rule name'), { target: { value: 'AC numeric enum' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Living Room Temperature — Living Room' }));
    const p = pane(dialog);

    fireEvent.click(within(p).getByRole('button', { name: 'Add Action' }));
    fireEvent.click(within(p).getByRole('button', { name: 'Control something' }));
    // Multi-function target requires explicit function choice; no accidental first-function selection.
    expect(within(p).getByRole('button', { name: 'Add action' })).toBeDisabled();
    fireEvent.click(within(p).getByRole('button', { name: 'Living AC — Living Room' }));
    expect(within(p).getByRole('button', { name: 'Add action' })).toBeDisabled();
    fireEvent.click(within(p).getByRole('button', { name: 'Function Fan Level' }));
    fireEvent.click(within(p).getByRole('combobox', { name: 'Function value' }));
    fireEvent.click(screen.getByRole('option', { name: '2' }));
    expect(within(p).getByRole('button', { name: 'Add action' })).not.toBeDisabled();
    fireEvent.click(within(p).getByRole('button', { name: 'Add action' }));

    fireEvent.click(within(p).getByRole('button', { name: 'Add Action' }));
    fireEvent.click(within(p).getByRole('button', { name: 'Control something' }));
    fireEvent.click(within(p).getByRole('button', { name: 'Living AC — Living Room' }));
    fireEvent.click(within(p).getByRole('button', { name: 'Function Eco' }));
    fireEvent.click(within(p).getByRole('combobox', { name: 'Function value' }));
    fireEvent.click(screen.getByRole('option', { name: 'false' }));
    fireEvent.click(within(p).getByRole('button', { name: 'Add action' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save rule' }));

    expect(props.onAddAutomation).toHaveBeenCalledWith(expect.objectContaining({
      actions: [
        expect.objectContaining({ capabilityId: 'fan_level', value: 2 }),
        expect.objectContaining({ capabilityId: 'eco', value: false }),
      ],
    }));
  });

  it('keeps frontend catalog endpoint-specific and hides unsupported/raw sources and functions', () => {
    const state = createAutomationState();
    const withRawMetric = {
      ...state,
      devices: state.devices.map((d) => d.id === 'dev-dual'
        ? { ...d, metrics: { ...d.metrics, undeclared_metric: 7 } } : d),
    };
    expect(findUiSource(withRawMetric, 'device', 'dev-dual', 'undeclared_metric')).toBeUndefined();
    expect(findUiSource(state, 'device', 'dev-dual', 'power', '1')?.propertyLabel).toBe('Gang 1 Power');
    expect(findUiSource(state, 'device', 'dev-dual', 'power', '2')?.propertyLabel).toBe('Gang 2 Power');
    expect(findUiSource(state, 'device', 'dev-dual', 'power')).toBeUndefined();
    expect(listUiSources(withRawMetric).some((s) => s.property === 'undeclared_metric')).toBe(false);
    expect(listUiFunctions(state).some((f) => f.capabilityId === 'temperature')).toBe(false);
  });
});
