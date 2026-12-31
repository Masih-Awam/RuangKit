// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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
