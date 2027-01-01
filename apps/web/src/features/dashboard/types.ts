import type { AppState, DashboardWidget } from '@ruangkit/contracts';
import type { NavTab } from '../../shared/navigation.ts';
import type { DashboardLayoutController } from './useDashboardLayout.ts';

export interface DashboardViewProps {
  state: AppState;
  selectedRoomId: string | 'all';
  customizeMode: boolean;
  layout: DashboardLayoutController;
  token?: string | null;
  onConfigureClimate?: () => void;
  onUpdateWidget?: (
    widgetId: string,
    patch: Partial<Omit<DashboardWidget, 'id' | 'mcuId' | 'virtualPin' | 'type'>>
  ) => void;
  onRemoveWidget: (widgetId: string) => void;
  onToggleDevice: (deviceId: string, source?: string) => void;
  onAdjustThermostat: (delta: number) => void;
  onToggleThermostat: () => void;
  onUpdateVirtualPin: (mcuId: string, pin: string, value: number | boolean | string) => void;
  onRunScene: (sceneId: string) => void;
  onNavigate: (tab: NavTab) => void;
}
