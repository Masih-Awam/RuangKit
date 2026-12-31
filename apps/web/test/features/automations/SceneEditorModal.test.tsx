// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { AutomationsView } from '../../../src/features/automations/AutomationsView.tsx';
import { listUiFunctions, listUiSources, describeRuleSummary, describeSceneSummary } from '../../../src/features/automations/automationCatalog.ts';
import { createAutomationState } from '../../fixtures/automationState.ts';

const TRACE = '00-11111111111111111111111111111111-2222222222222222-01';

function makeProps(state = createAutomationState()) {
  return {
    state, token: 'token-1',
    onRunScene: vi.fn(() => 'trace-run'),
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

function openNewScene(props: ReturnType<typeof makeProps>) {
  render(<AutomationsView {...props} />);
  fireEvent.click(screen.getByRole('tab', { name: 'Scenes tab' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  fireEvent.click(screen.getByRole('button', { name: 'New Scene' }));
  return screen.getByRole('dialog', { name: 'New scene' });
}

describe('AutomationsView.sceneEditor - independent capability actions', () => {
  it('adds multiple independent actions with distinct values and edits a scene preserving ID', () => {
    const props = makeProps();
    const dialog = openNewScene(props);
    fireEvent.change(within(dialog).getByLabelText('Scene name'), { target: { value: 'Good Night' } });
    let pane = dialog.querySelector('[data-editor="actions"]') as HTMLElement;

    fireEvent.click(within(pane).getByRole('button', { name: 'Add Action' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Control something' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Dual Relay — Bedroom' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Function Gang 1 Power' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Turn off' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Add action' }));

    fireEvent.click(within(pane).getByRole('button', { name: 'Add Action' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Control something' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Dual Relay — Bedroom' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Function Gang 2 Power' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Turn on' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Add action' }));

    expect(within(dialog).getAllByRole('listitem')).toHaveLength(2);
    const items = within(dialog).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Turn off Dual Relay · Gang 1 Power');
    expect(items[1]).toHaveTextContent('Turn on Dual Relay · Gang 2 Power');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save scene' }));
    expect(props.onAddScene).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Good Night',
      actions: [
        expect.objectContaining({ targetType: 'device', targetId: 'dev-dual', capabilityId: 'power', endpoint: '1', value: false }),
        expect.objectContaining({ targetType: 'device', targetId: 'dev-dual', capabilityId: 'power', endpoint: '2', value: true }),
      ],
    }));

    // Scene edit roundtrip preserves the saved scene ID.
    const view = render(<AutomationsView {...props} commandResult={{ seq: 1, action: 'scene:add', traceparent: TRACE, ok: true }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit scene Evening Lights' }));
    const editDialog = screen.getByRole('dialog', { name: 'Edit scene' });
    fireEvent.change(within(editDialog).getByLabelText('Scene name'), { target: { value: 'Evening Lights v2' } });
    fireEvent.click(within(editDialog).getByRole('button', { name: 'Save scene' }));
    expect(props.onUpdateScene).toHaveBeenCalledWith('scn-evening', expect.objectContaining({ name: 'Evening Lights v2' }));
    view.unmount();
  });

  it('keeps scene draft and shows correlated rejection message', () => {
    const props = makeProps();
    props.onAddScene.mockReturnValue('00-bad00000000000000000000000000000-2222222222222222-01');
    const view = render(<AutomationsView {...props} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Scenes tab' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.click(screen.getByRole('button', { name: 'New Scene' }));
    const dialog = screen.getByRole('dialog', { name: 'New scene' });
    fireEvent.change(within(dialog).getByLabelText('Scene name'), { target: { value: 'Rejected Scene' } });
    const pane = dialog.querySelector('[data-editor="actions"]') as HTMLElement;
    fireEvent.click(within(pane).getByRole('button', { name: 'Add Action' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Control something' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Living Room Fan — Living Room' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Function Power' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Turn on' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Add action' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save scene' }));

    view.rerender(<AutomationsView {...props}
      commandResult={{
        seq: 1, action: 'scene:add',
        traceparent: '00-bad00000000000000000000000000000-2222222222222222-01',
        ok: false, problem: { type: 'x', title: 'Invalid', status: 422, detail: 'Function unavailable.' },
      }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Function unavailable.');
    expect(screen.getByLabelText('Scene name')).toHaveValue('Rejected Scene');
    view.unmount();
  });
});

describe('automationCatalog UI helpers - disambiguation and human summaries', () => {
  it('disambiguates same-named devices across rooms and hides read-only capabilities from functions', () => {
    const base = createAutomationState();
    const duplicate = {
      ...base.devices[0]!,
      id: 'dev-temp-bed', name: 'Living Room Temperature', roomId: 'room-2',
    };
    const state = createAutomationState({ devices: [...base.devices, duplicate] });
    const sources = listUiSources(state).filter((s) => s.targetLabel === 'Living Room Temperature');
    expect(sources).toHaveLength(2);
    expect(sources.map((s) => s.roomLabel).sort()).toEqual(['Bedroom', 'Living Room']);
    expect(sources.every((s) => s.id.includes(s.targetId))).toBe(true);

    const functions = listUiFunctions(state);
    expect(functions.some((f) => f.capabilityId === 'temperature')).toBe(false);
    expect(functions.filter((f) => f.targetId === 'dev-dual' && f.capabilityId === 'power'))
      .toHaveLength(2);
  });

  it('describes saved rules and scenes in human-readable form', () => {
    const state = createAutomationState();
    expect(describeRuleSummary(state, state.automations[0]!)).toBe(
      'When Living Room Temperature rises above 30 °C, then turn on Living Room Fan · Power'
    );
    expect(describeSceneSummary(state, state.scenes[0]!)).toBe('turn on Dual Relay · Gang 1 Power');
  });
});
