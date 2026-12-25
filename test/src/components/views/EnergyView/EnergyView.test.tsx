// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { EnergyView } from '../../../../../src/components/views/EnergyView';
import { createMockAppState } from '../../../../fixtures/mockAppState';

describe('src/components/views/EnergyView', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('renders empty and populated energy series/breakdown including peak bars and exports CSV', () => {
    const emptyState = createMockAppState({ energySeries: [], energyBreakdown: [] });
    const { rerender } = render(<EnergyView state={emptyState} />);
    expect(screen.getByText('Waiting for meter packets...')).toBeInTheDocument();
    expect(screen.getByText('No meter telemetry yet.')).toBeInTheDocument();

    const populated = createMockAppState({
      energySeries: [
        { label: '08:00', kwh: 0.5, watt: 120, maxKwh: 2.0 },
        { label: '09:00', kwh: 1.9, watt: 480, maxKwh: 2.0 },
      ],
      energyBreakdown: [
        { id: 'b1', name: 'Zero Meter', color: '', kwhTotal: 0, wattNow: 0 },
      ],
    });
    rerender(<EnergyView state={populated} />);
    expect(screen.getByText('Zero Meter')).toBeInTheDocument();
    expect(screen.getByText('0%')).toBeInTheDocument();

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:energy');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'CSV' }));
    expect(createUrlSpy).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    expect(revokeSpy).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1000));
    expect(revokeSpy).toHaveBeenCalledWith('blob:energy');

    const nonZeroBreakdown = createMockAppState({
      energySeries: populated.energySeries,
      energyBreakdown: [
        { id: 'b2', name: 'Main Panel', color: '#559129', kwhTotal: 10, wattNow: 480 },
      ],
    });
    rerender(<EnergyView state={nonZeroBreakdown} />);
    expect(screen.getByText('Main Panel')).toBeInTheDocument();
    expect(screen.getByText('100%')).toBeInTheDocument();
  });
});
