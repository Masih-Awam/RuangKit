// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TuyaIrAcLearnPanel } from '../../../src/features/devices/TuyaIrAcLearnPanel.tsx';

describe('TuyaIrAcLearnPanel', () => {
  it('freezes AC target and dispatches learn only on explicit Start AC learn', () => {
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

    fireEvent.change(screen.getByLabelText('AC learn mode'), { target: { value: 'dry' } });
    fireEvent.change(screen.getByLabelText('AC learn temperature'), { target: { value: '22' } });
    fireEvent.change(screen.getByLabelText('AC learn fan'), { target: { value: 'high' } });
    expect(onStartAcLearn).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Start AC learn' }));
    expect(onStartAcLearn).toHaveBeenCalledWith(
      'Bedroom AC',
      'AC Dry 22C High',
      { power: 'on', mode: 'dry', tempC: 22, fan: 'high' },
      false
    );
  });

  it('omits mode/temp/fan when Power is Off', () => {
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

    fireEvent.change(screen.getByLabelText('AC learn power'), { target: { value: 'off' } });
    expect(screen.queryByLabelText('AC learn mode')).toBeNull();
    expect(screen.queryByLabelText('AC learn temperature')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Start AC learn' }));
    expect(onStartAcLearn).toHaveBeenCalledWith('Bedroom AC', 'AC Off', { power: 'off' }, false);
  });
});
