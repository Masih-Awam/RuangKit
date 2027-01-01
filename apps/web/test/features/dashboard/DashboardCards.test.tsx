// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  renderDashboardCard,
  type DashboardCardProps,
} from '../../../src/features/dashboard/DashboardCards.tsx';
import {
  DASHBOARD_CARDS,
  DEFAULT_HERO_IMAGE,
  type DashboardCardId,
} from '../../../src/features/dashboard/dashboardLayoutModel.ts';
import { buildDashboardModel } from '../../../src/features/dashboard/model.ts';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

function renderCard(
  cardId: DashboardCardId,
  overrides: Partial<Omit<DashboardCardProps, 'cardId'>> = {}
) {
  const state = overrides.state ?? createMockAppState();
  const props = {
    state,
    model: buildDashboardModel(state, 'all'),
    interactive: true,
    onToggleThermostat: vi.fn(),
    onAdjustThermostat: vi.fn(),
    onNavigate: vi.fn(),
    heroImage: DEFAULT_HERO_IMAGE,
    ...overrides,
  };
  const view = render(<>{renderDashboardCard(cardId, props)}</>);
  return { ...view, props };
}

describe('DashboardCards', () => {
  it('renders every built-in card with its expected title and content', () => {
    renderCard('hero');
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute(
      'src',
      DEFAULT_HERO_IMAGE
    );
    expect(screen.getByText('Home Climate')).toBeInTheDocument();

    const titles: Array<[DashboardCardId, string]> = [
      ['power_load', 'Power Load'],
      ['power_consumption', 'Power Consumption'],
      ['indoor_climate', 'Indoor Climate'],
      ['air_moisture', 'Air Moisture'],
      ['active_nodes', 'Active Nodes'],
      ['grid_voltage', 'Grid Voltage'],
      ['telemetry_trend', 'Telemetry Trend'],
      ['air_co2', 'Air CO₂'],
    ];
    for (const [cardId, title] of titles) {
      expect(DASHBOARD_CARDS.some((card) => card.id === cardId)).toBe(true);
      const view = renderCard(cardId);
      expect(screen.getByText(title)).toBeInTheDocument();
      view.unmount();
    }
  });

  it('keeps card controls interactive only in view mode and shows truthful unbound/bound climate states', () => {
    const onConfigureClimate = vi.fn();
    const interactive = renderCard('hero', { onConfigureClimate });
    expect(screen.getByText('--°C')).toBeInTheDocument();
    expect(screen.getByText('Unconfigured')).toBeInTheDocument();
    expect(screen.queryByText('24°C')).toBeNull();
    expect(screen.queryByText('Climate Paused')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Configure Climate' })[0]);
    expect(onConfigureClimate).toHaveBeenCalled();
    interactive.unmount();

    const metric = renderCard('indoor_climate');
    fireEvent.click(screen.getByRole('button', { name: /Indoor Climate/ }));
    fireEvent.keyDown(screen.getByRole('button', { name: /Indoor Climate/ }), { key: 'Enter' });
    expect(metric.props.onNavigate).toHaveBeenCalledWith('hardware');
    metric.unmount();

    const editHero = renderCard('hero', { interactive: false, onConfigureClimate });
    expect(screen.getAllByRole('button', { name: 'Configure Climate' })[0]).toBeDisabled();
    editHero.unmount();

    // Bound IR blaster + independent room sensor renders measured room temp and bound source
    const boundState = createMockAppState({
      cores: [{ ...createMockAppState().cores[0], id: 'core-1', name: 'Home', status: 'connected' }],
      devices: [
        {
          id: 'dev-ir-1',
          name: 'IR AC Rumah',
          roomId: 'room-1',
          category: 'climate',
          protocol: 'tuya_local',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: '2027-01-01T20:00:00Z',
          tuyaDeviceId: 'ty-ir-1',
          tuyaMode: 'local',
          tuyaIrProfile: 'wifi_system_dp201_202_v1',
          coreId: 'core-1',
          tuyaCanonicalDeviceId: 'd_0123456789abcdef01234567',
        },
        {
          id: 'dev-sensor-1',
          name: 'Living Sensor',
          roomId: 'room-1',
          category: 'sensors',
          protocol: 'zigbee2mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: '2027-01-01T20:00:00Z',
          coreId: 'core-1',
          metrics: { temperature: 26.4 },
        },
      ],
    });
    const boundView = renderCard('hero', {
      state: boundState,
      climateConfig: {
        name: 'Living Room AC',
        sourceKind: 'ir',
        coreId: 'core-1',
        deviceId: 'dev-ir-1',
        remoteId: 'rem-1',
        remoteName: 'Bedroom AC',
        sensorCoreId: 'core-1',
        sensorDeviceId: 'dev-sensor-1',
      },
    });
    expect(screen.getByText('Living Room AC')).toBeInTheDocument();
    expect(screen.getByText('26.4°C')).toBeInTheDocument();
    expect(screen.getByText('Room · Living Sensor')).toBeInTheDocument();
    expect(screen.getByText(/Home · IR AC Rumah \(Bedroom AC\)/)).toBeInTheDocument();
    boundView.unmount();

    renderCard('indoor_climate', { interactive: false });
    expect(screen.getByText('Indoor Climate').closest('[role="button"]')).toBeNull();
  });

  it('uses card-specific navigation and handles missing CO2 telemetry', () => {
    const state = createMockAppState();
    const model = buildDashboardModel(state, 'all');
    const props = {
      state,
      model,
      interactive: true,
      onToggleThermostat: vi.fn(),
      onAdjustThermostat: vi.fn(),
      onNavigate: vi.fn(),
      heroImage: DEFAULT_HERO_IMAGE,
    };
    render(
      <>
        {renderDashboardCard('power_load', props)}
        {renderDashboardCard('power_consumption', props)}
        {renderDashboardCard('telemetry_trend', props)}
        {renderDashboardCard('air_co2', props)}
      </>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open Energy details' }));
    fireEvent.click(screen.getByRole('button', { name: 'View power consumption' }));
    fireEvent.click(screen.getByRole('button', { name: 'View telemetry trend' }));
    fireEvent.click(screen.getByRole('button', { name: 'Inspect Air Quality sensor' }));
    expect(props.onNavigate).toHaveBeenCalledTimes(4);
    expect(props.onNavigate).toHaveBeenNthCalledWith(1, 'energy');
    expect(props.onNavigate).toHaveBeenNthCalledWith(2, 'energy');
    expect(props.onNavigate).toHaveBeenNthCalledWith(3, 'energy');
    expect(props.onNavigate).toHaveBeenNthCalledWith(4, 'hardware');
    expect(screen.getByRole('status')).toHaveTextContent('No CO₂ sensor data available.');
    expect(screen.queryByRole('meter', { name: 'Current CO₂ level' })).toBeNull();
  });

  it('falls back to DEFAULT_HERO_IMAGE when a custom hero image fails to load', () => {
    renderCard('hero', { heroImage: 'https://broken.example.com/missing.jpg' });
    const img = screen.getByAltText('RuangKit smart living space');
    expect(img).toHaveAttribute('src', 'https://broken.example.com/missing.jpg');
    fireEvent.error(img);
    expect(img).toHaveAttribute('src', DEFAULT_HERO_IMAGE);
  });

  it('distinguishes empty energy series from measured telemetry', () => {
    const emptyEnergyState = createMockAppState({ energySeries: [] });
    const view1 = renderCard('power_consumption', { state: emptyEnergyState });
    expect(screen.getByText(/Waiting for data/)).toBeInTheDocument();
    view1.unmount();

    renderCard('telemetry_trend', { state: emptyEnergyState });
    expect(screen.getByText(/Waiting for data/)).toBeInTheDocument();
  });
});
