// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { AutomationsView } from '../../../src/features/automations/AutomationsView.tsx';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

describe('src/components/views/AutomationsView', () => {
  it('handles scene creation, rule creation, toggles, test runs, deletions, and empty states', () => {
    const onRunScene = vi.fn();
    const onAddScene = vi.fn();
    const onDeleteScene = vi.fn();
    const onToggleAutomation = vi.fn();
    const onTestRunAutomation = vi.fn();
    const onAddAutomation = vi.fn();
    const onDeleteAutomation = vi.fn();
    const onNotifyError = vi.fn();
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    const state = createMockAppState();
    state.automations.push({
      id: 'aut-2',
      name: 'Night Off',
      enabled: false,
      icon: 'shield',
      trigger: { type: 'virtualPin', sourceId: 'mcu-1', sourceLabel: 'ESP', pin: 'V0', operator: '==', threshold: 0 },
      action: { type: 'device', targetId: 'dev-1', targetLabel: 'Living Lamp', value: false },
    });

    const { rerender } = render(
      <AutomationsView
        state={state}
        onRunScene={onRunScene}
        onAddScene={onAddScene}
        onDeleteScene={onDeleteScene}
        onToggleAutomation={onToggleAutomation}
        onTestRunAutomation={onTestRunAutomation}
        onAddAutomation={onAddAutomation}
        onDeleteAutomation={onDeleteAutomation}
        onNotifyError={onNotifyError}
      />
    );

    // Scenes strip actions: scene name is passive, only explicit Run executes.
    expect(screen.queryByRole('button', { name: 'Morning' })).toBeNull();
    fireEvent.click(screen.getByText('Morning'));
    expect(onRunScene).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: 'Run' })[0]);
    expect(onRunScene).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Delete scene Morning' }));
    expect(onDeleteScene).toHaveBeenCalledWith('scn-1');

    // Rules list actions
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle High Temp Fan' }));
    expect(onToggleAutomation).toHaveBeenCalledWith('aut-1');
    fireEvent.click(screen.getAllByRole('button', { name: /Test/i })[0]);
    expect(onTestRunAutomation).toHaveBeenCalledWith('aut-1');
    fireEvent.click(screen.getByRole('button', { name: 'Delete High Temp Fan' }));
    expect(onDeleteAutomation).toHaveBeenCalledWith('aut-1');
    expect(screen.getByText(/Living Lamp\s+OFF/)).toBeInTheDocument();

    // New Scene flow
    fireEvent.click(screen.getByRole('button', { name: /New Scene/i }));
    const sceneForm = screen.getByLabelText('Scene name').closest('form')!;
    fireEvent.submit(sceneForm);
    expect(screen.getByText('Scene name required.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Scene name'), { target: { value: 'Relax' } });
    fireEvent.submit(sceneForm);
    expect(screen.getByText('Select at least one device for this scene.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Scene icon'), { target: { value: 'moon' } });
    fireEvent.change(screen.getByLabelText('Scene accent'), { target: { value: 'purple' } });
    fireEvent.click(screen.getByRole('button', { name: 'Action: Turn ON' }));
    const devPill = screen.getByRole('button', { name: 'Living Lamp' });
    fireEvent.click(devPill);
    fireEvent.click(devPill);
    fireEvent.click(devPill);
    fireEvent.submit(sceneForm);

    expect(onAddScene).toHaveBeenCalledWith({
      name: 'Relax',
      accent: 'purple',
      icon: 'moon',
      actions: [{ targetType: 'device', targetId: 'dev-1', value: false }],
    });

    // New Rule flow
    fireEvent.click(screen.getByRole('button', { name: /New Rule/i }));
    const ruleForm = screen.getByLabelText('Rule name').closest('form')!;
    fireEvent.submit(ruleForm);
    expect(screen.getByText('Rule name required.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Rule name'), { target: { value: 'Cool Down' } });
    fireEvent.submit(ruleForm);
    expect(screen.getByText('Select a source node, sensor key, and target device.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Source node'), { target: { value: 'mcu-1' } });
    fireEvent.change(screen.getByPlaceholderText('Sensor key (e.g. CO2)'), { target: { value: 'temp' } });
    fireEvent.change(screen.getByLabelText('Operator'), { target: { value: '<' } });
    fireEvent.change(screen.getByLabelText('Threshold'), { target: { value: '28' } });
    fireEvent.change(screen.getByLabelText('Threshold'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Target device'), { target: { value: 'dev-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn ON' }));
    fireEvent.submit(ruleForm);
    expect(screen.getByText('Enter a valid numeric threshold.')).toBeInTheDocument();
    expect(onAddAutomation).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Threshold'), { target: { value: '28' } });
    fireEvent.submit(ruleForm);

    expect(onAddAutomation).toHaveBeenCalledWith({
      name: 'Cool Down',
      enabled: true,
      icon: 'cpu',
      trigger: {
        type: 'virtualPin',
        sourceId: 'mcu-1',
        sourceLabel: 'ESP32 Living',
        pin: 'temp',
        operator: '<',
        threshold: 28,
      },
      action: {
        type: 'device',
        targetId: 'dev-2',
        targetLabel: 'Tuya AC Plug',
        value: false,
      },
    });

    // Stale targetId fallback to first device without commandTopic
    const fallbackState = createMockAppState({
      devices: [
        {
          ...state.devices[0],
          id: 'dev-fallback',
          commandTopic: undefined,
        },
      ],
    });
    rerender(
      <AutomationsView
        state={fallbackState}
        onRunScene={onRunScene}
        onAddScene={onAddScene}
        onDeleteScene={onDeleteScene}
        onToggleAutomation={onToggleAutomation}
        onTestRunAutomation={onTestRunAutomation}
        onAddAutomation={onAddAutomation}
        onDeleteAutomation={onDeleteAutomation}
        onNotifyError={onNotifyError}
      />
    );

    // Empty state + open scene & rule forms when devices & microcontrollers are empty
    const emptyState = createMockAppState({
      devices: [],
      microcontrollers: [],
      scenes: [],
      automations: [],
    });
    rerender(
      <AutomationsView
        state={emptyState}
        onRunScene={onRunScene}
        onAddScene={onAddScene}
        onDeleteScene={onDeleteScene}
        onToggleAutomation={onToggleAutomation}
        onTestRunAutomation={onTestRunAutomation}
        onAddAutomation={onAddAutomation}
        onDeleteAutomation={onDeleteAutomation}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.getByText('No scenes created yet.')).toBeInTheDocument();
    expect(screen.getByText('No automation rules yet.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /New Scene/i }));
    expect(screen.getByText(/No devices synced yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /New Rule/i }));
    expect(screen.getByText('No nodes available')).toBeInTheDocument();
    expect(screen.getByText('No devices available')).toBeInTheDocument();
  });
});

describe('AutomationsView pagination and searchable device selectors', () => {
  it('paginates scenes and rules independently and bounds searchable device pickers', () => {
    const onAddAutomation = vi.fn();
    const onRunScene = vi.fn();
    const onAddSceneProp = vi.fn();
    const onDeleteScene = vi.fn();
    const onToggleAutomation = vi.fn();
    const onTestRunAutomation = vi.fn();
    const onDeleteAutomation = vi.fn();
    const onNotifyError = vi.fn();
    const base = createMockAppState();
    const devices = Array.from({ length: 40 }, (_, index) => ({
      ...base.devices[index % base.devices.length],
      id: `auto-dev-${index}`,
      name: `Selector Device ${index + 1}`,
      commandTopic: index === 0 ? 'cmd/0' : undefined,
    }));
    const scenes = Array.from({ length: 20 }, (_, index) => ({
      ...base.scenes[index % base.scenes.length],
      id: `auto-scene-${index}`,
      name: `Scene ${index + 1}`,
    }));
    const automations = Array.from({ length: 15 }, (_, index) => ({
      ...base.automations[index % base.automations.length],
      id: `auto-rule-${index}`,
      name: `Rule ${index + 1}`,
    }));
    const state = createMockAppState({ devices, scenes, automations });
    const renderView = (nextState: typeof state) => (
      <AutomationsView
        state={nextState}
        onRunScene={onRunScene}
        onAddScene={onAddSceneProp}
        onDeleteScene={onDeleteScene}
        onToggleAutomation={onToggleAutomation}
        onTestRunAutomation={onTestRunAutomation}
        onAddAutomation={onAddAutomation}
        onDeleteAutomation={onDeleteAutomation}
        onNotifyError={onNotifyError}
      />
    );
    const { rerender } = render(renderView(state));
    const scenesSection = screen.getByRole('region', { name: 'Scenes' });
    const rulesSection = screen.getByRole('region', { name: 'Rules' });

    expect(within(scenesSection).getAllByRole('button', { name: /^Delete scene / })).toHaveLength(8);
    expect(within(scenesSection).getByText('20 total')).toBeInTheDocument();
    expect(within(scenesSection).getByText('1/3')).toBeInTheDocument();
    expect(within(rulesSection).getAllByRole('button', { name: /^Delete Rule / })).toHaveLength(6);
    expect(within(rulesSection).getByText('15 total')).toBeInTheDocument();
    expect(within(rulesSection).getByText('1/3')).toBeInTheDocument();

    fireEvent.click(within(scenesSection).getByRole('button', { name: 'Next' }));
    expect(within(scenesSection).getByText('2/3')).toBeInTheDocument();
    expect(within(scenesSection).getByText('Scene 9')).toBeInTheDocument();
    expect(within(scenesSection).queryByText('Scene 1')).toBeNull();
    expect(within(rulesSection).getByText('1/3')).toBeInTheDocument();

    fireEvent.change(within(scenesSection).getByLabelText('Rows per page'), { target: { value: '16' } });
    expect(within(scenesSection).getByText('1/2')).toBeInTheDocument();
    expect(within(scenesSection).getAllByRole('button', { name: /^Delete scene / })).toHaveLength(16);

    fireEvent.click(within(rulesSection).getByRole('button', { name: 'Next' }));
    expect(within(rulesSection).getByText('2/3')).toBeInTheDocument();
    expect(within(rulesSection).getByText('Rule 7')).toBeInTheDocument();

    // Shrink clamps page and hides controls when no longer needed.
    rerender(renderView({ ...state, scenes: scenes.slice(0, 2), automations: automations.slice(0, 2) }));
    expect(within(screen.getByRole('region', { name: 'Scenes' })).queryByText('2 total')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Scenes' })?.querySelector('[data-pagination]')).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Rules' })).getByText('Rule 2')).toBeInTheDocument();
    rerender(renderView(state));

    // Scene picker is searchable and bounded at 32 rendered choices.
    fireEvent.click(screen.getByRole('button', { name: /New Scene/i }));
    const sceneForm = screen.getByLabelText('Scene name').closest('form')!;
    expect(within(sceneForm).getAllByRole('button', { name: /^Selector Device / })).toHaveLength(32);
    expect(within(sceneForm).getByText(/Showing first 32 of 40 devices/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search scene devices'), { target: { value: 'Selector Device 40' } });
    const hiddenDevice = within(sceneForm).getByRole('button', { name: 'Selector Device 40' });
    fireEvent.click(hiddenDevice);
    expect(within(sceneForm).getByText('1 selected')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Scene name'), { target: { value: 'Hidden Pick' } });
    fireEvent.submit(sceneForm);
    expect(onAddSceneProp).toHaveBeenCalledWith({
      name: 'Hidden Pick',
      accent: 'emerald',
      icon: 'sun',
      actions: [{ targetType: 'device', targetId: 'auto-dev-39', value: true }],
    });

    // Rule target picker supports searching while preserving the current selection.
    fireEvent.click(screen.getByRole('button', { name: /New Rule/i }));
    const ruleForm = screen.getByLabelText('Rule name').closest('form')!;
    fireEvent.change(screen.getByLabelText('Search target devices'), { target: { value: 'Selector Device 40' } });
    const targetSelect = screen.getByLabelText('Target device');
    expect(within(targetSelect).getByRole('option', { name: 'Selector Device 40' })).toBeInTheDocument();
    expect(within(targetSelect).queryByRole('option', { name: 'Selector Device 20' })).toBeNull();
    fireEvent.change(targetSelect, { target: { value: 'auto-dev-39' } });
    fireEvent.change(screen.getByLabelText('Rule name'), { target: { value: 'Search Rule' } });
    fireEvent.change(screen.getByPlaceholderText('Sensor key (e.g. CO2)'), { target: { value: 'temp' } });
    fireEvent.change(screen.getByLabelText('Threshold'), { target: { value: '25' } });
    fireEvent.submit(ruleForm);
    expect(onAddAutomation).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Search Rule',
      action: expect.objectContaining({ targetId: 'auto-dev-39' }),
    }));
  });
});
