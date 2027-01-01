// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { AutomationsView } from '../../../src/features/automations/AutomationsView.tsx';
import { createAutomationState } from '../../fixtures/automationState.ts';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

function makeProps(state = createAutomationState()) {
  return {
    state,
    onRunScene: vi.fn(() => 'trace-run'),
    onAddScene: vi.fn(() => 'trace-scene'),
    onUpdateScene: vi.fn(() => 'trace-scene-upd'),
    onDeleteScene: vi.fn(),
    onToggleAutomation: vi.fn(),
    onTestRunAutomation: vi.fn(),
    onAddAutomation: vi.fn(() => 'trace-add'),
    onUpdateAutomation: vi.fn(() => 'trace-upd'),
    onDeleteAutomation: vi.fn(),
    onNotifyError: vi.fn(),
  };
}

describe('features/automations/AutomationsView - compact shell and cards', () => {
  it('shows compact Rules/Scenes tabs, one Create choice, summaries, and card actions', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const props = makeProps();
    render(<AutomationsView {...props} />);

    expect(screen.getByRole('tab', { name: 'Rules tab' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Scenes tab' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('button', { name: 'Create' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New Rule' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(screen.getByRole('button', { name: 'New Rule' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New Scene' })).toBeInTheDocument();

    // Rule summary is human-readable, no raw operator or pin jargon.
    const rules = screen.getByRole('region', { name: 'Rules' });
    expect(within(rules).getByText(/Living Room Temperature rises above 30 °C/)).toBeInTheDocument();
    expect(within(rules).getByText(/turn on Living Room Fan · Power/)).toBeInTheDocument();
    fireEvent.click(within(rules).getByRole('switch', { name: 'Toggle Cool the living room' }));
    expect(props.onToggleAutomation).toHaveBeenCalledWith('aut-cool');
    fireEvent.click(within(rules).getByRole('button', { name: 'Test Cool the living room (sends actual commands)' }));
    expect(props.onTestRunAutomation).toHaveBeenCalledWith('aut-cool');
    fireEvent.click(within(rules).getByRole('button', { name: 'Edit Cool the living room' }));
    expect(screen.getByRole('dialog', { name: 'Edit rule' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close rule editor' }));
    fireEvent.click(within(rules).getByRole('button', { name: 'Delete Cool the living room' }));
    expect(props.onDeleteAutomation).toHaveBeenCalledWith('aut-cool');

    fireEvent.click(screen.getByRole('tab', { name: 'Scenes tab' }));
    const scenes = screen.getByRole('region', { name: 'Scenes' });
    expect(within(scenes).getByText('Evening Lights')).toBeInTheDocument();
    expect(within(scenes).getByText(/turn on Dual Relay · Gang 1 Power/)).toBeInTheDocument();
    fireEvent.click(within(scenes).getByRole('button', { name: 'Run' }));
    expect(props.onRunScene).toHaveBeenCalledWith('scn-evening');
    fireEvent.click(within(scenes).getByRole('button', { name: 'Edit scene Evening Lights' }));
    expect(screen.getByRole('dialog', { name: 'Edit scene' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close scene editor' }));
    fireEvent.click(within(scenes).getByRole('button', { name: 'Delete scene Evening Lights' }));
    expect(props.onDeleteScene).toHaveBeenCalledWith('scn-evening');
  });

  it('shows an actionable reason and last result on disabled rules with stale sources', () => {
    const base = createAutomationState();
    const state = createAutomationState({
      devices: base.devices.filter((d) => d.id !== 'dev-temp'),
      automations: [{ ...base.automations[0]!, enabled: false, lastResult: 'failed' }],
    });
    render(<AutomationsView {...makeProps(state)} />);
    expect(screen.getByText('The source used by this rule is no longer available. Edit the rule to pick a source.'))
      .toBeInTheDocument();
    expect(screen.getByText(/Last: failed/)).toBeInTheDocument();
  });

  it('renders empty states and create flow with no devices or sources', () => {
    const state = createMockAppState({ devices: [], microcontrollers: [], scenes: [], automations: [] });
    const props = makeProps(state);
    render(<AutomationsView {...props} />);
    expect(screen.getByText('No automation rules yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Scenes tab' }));
    expect(screen.getByText('No scenes created yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.click(screen.getByRole('button', { name: 'New Rule' }));
    expect(screen.getByText('No readable sources match.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Action' })).toBeDisabled();
  });
});

describe('AutomationsView pagination and compact lists', () => {
  it('paginates scenes and rules independently and preserves compact controls', () => {
    const base = createAutomationState();
    const devices = Array.from({ length: 40 }, (_, index) => ({
      ...base.devices[1]!,
      id: `auto-dev-${index}`,
      name: `Selector Device ${index + 1}`,
    }));
    const scenes = Array.from({ length: 20 }, (_, index) => ({
      ...base.scenes[0]!,
      id: `auto-scene-${index}`,
      name: `Scene ${index + 1}`,
      actions: [{ targetType: 'device' as const, targetId: devices[0]!.id, capabilityId: 'power', value: true }],
    }));
    const automations = Array.from({ length: 15 }, (_, index) => ({
      ...base.automations[0]!,
      id: `auto-rule-${index}`,
      name: `Rule ${index + 1}`,
    }));
    const state = createAutomationState({ devices, scenes, automations });
    const props = makeProps(state);
    const { rerender } = render(<AutomationsView {...props} />);

    const rulesSection = screen.getByRole('region', { name: 'Rules' });
    expect(within(rulesSection).getAllByRole('button', { name: /^Delete Rule / })).toHaveLength(6);
    expect(within(rulesSection).getByText('15 total')).toBeInTheDocument();
    expect(within(rulesSection).getByText('1/3')).toBeInTheDocument();
    fireEvent.click(within(rulesSection).getByRole('button', { name: 'Next' }));
    expect(within(rulesSection).getByText('2/3')).toBeInTheDocument();
    expect(within(rulesSection).getByText('Rule 7')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Scenes tab' }));
    const scenesSection = screen.getByRole('region', { name: 'Scenes' });
    expect(within(scenesSection).getAllByRole('button', { name: /^Delete scene / })).toHaveLength(8);
    expect(within(scenesSection).getByText('20 total')).toBeInTheDocument();
    expect(within(scenesSection).getByText('1/3')).toBeInTheDocument();
    fireEvent.click(within(scenesSection).getByRole('button', { name: 'Next' }));
    expect(within(scenesSection).getByText('2/3')).toBeInTheDocument();
    expect(within(scenesSection).getByText('Scene 9')).toBeInTheDocument();
    fireEvent.click(within(scenesSection).getByRole('combobox', { name: 'Rows per page' }));
    fireEvent.click(screen.getByRole('option', { name: '16' }));
    expect(within(scenesSection).getAllByRole('button', { name: /^Delete scene / })).toHaveLength(16);

    rerender(<AutomationsView {...props} state={{ ...state, scenes: scenes.slice(0, 2), automations: automations.slice(0, 2) }} />);
    expect(screen.getByRole('region', { name: 'Scenes' }).querySelector('[data-pagination]')).toBeNull();
  });
});
