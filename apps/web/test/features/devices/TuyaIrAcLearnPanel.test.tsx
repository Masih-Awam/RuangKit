// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TuyaIrAcLearnPanel } from '../../../src/features/devices/TuyaIrAcLearnPanel.tsx';

describe('TuyaIrAcLearnPanel', () => {
  it('freezes AC target and dispatches learn only on explicit Start AC learn', () => {
    const onStartAcLearn = vi.fn();
    const { rerender } = render(
      <TuyaIrAcLearnPanel
        remoteName="Bedroom AC"
        codes={[]}
        writesBlocked={false}
        timeoutSeconds={30}
        overwrite={false}
        inputClass="rounded border px-2 py-1"
        onStartAcLearn={onStartAcLearn}
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'AC learn mode' }));
    fireEvent.click(screen.getByRole('option', { name: 'Dry' }));
    fireEvent.change(screen.getByLabelText('AC learn temperature'), { target: { value: '22' } });
    fireEvent.click(screen.getByRole('combobox', { name: 'AC learn fan' }));
    fireEvent.click(screen.getByRole('option', { name: 'High' }));
    expect(onStartAcLearn).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Start AC learn' }));
    expect(onStartAcLearn).toHaveBeenCalledWith(
      'Bedroom AC',
      'AC Dry 22C High',
      { power: 'on', mode: 'dry', tempC: 22, fan: 'high' },
      false
    );

    // F18: Active operation freezes target inputs
    rerender(
      <TuyaIrAcLearnPanel
        remoteName="Bedroom AC"
        codes={[]}
        writesBlocked={false}
        activeOperation
        frozenState={{ power: 'on', mode: 'dry', tempC: 22, fan: 'high' }}
        timeoutSeconds={30}
        overwrite={false}
        inputClass="rounded border px-2 py-1"
        onStartAcLearn={onStartAcLearn}
      />
    );
    expect(screen.getByText('Guided AC Learning (Target Frozen)')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'AC learn mode' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Start AC learn' })).toBeDisabled();
  });

  it('supports optional N/A dimensions and omits mode/temp/fan when Power is Off', () => {
    const onStartAcLearn = vi.fn();
    render(
      <TuyaIrAcLearnPanel
        remoteName="Bedroom AC"
        codes={[]}
        writesBlocked={false}
        timeoutSeconds={30}
        overwrite={false}
        inputClass="rounded border px-2 py-1"
        onStartAcLearn={onStartAcLearn}
      />
    );

    // F17: Fan-only mode with N/A temperature
    fireEvent.click(screen.getByRole('combobox', { name: 'AC learn mode' }));
    fireEvent.click(screen.getByRole('option', { name: 'Fan' }));
    fireEvent.change(screen.getByLabelText('AC learn temperature'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start AC learn' }));
    expect(onStartAcLearn).toHaveBeenCalledWith(
      'Bedroom AC',
      'AC Fan Auto',
      { power: 'on', mode: 'fan', fan: 'auto' },
      false
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'AC learn power' }));
    fireEvent.click(screen.getByRole('option', { name: 'Off' }));
    expect(screen.queryByRole('combobox', { name: 'AC learn mode' })).toBeNull();
    expect(screen.queryByLabelText('AC learn temperature')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Start AC learn' }));
    expect(onStartAcLearn).toHaveBeenCalledWith('Bedroom AC', 'AC Off', { power: 'off' }, false);
  });
});
