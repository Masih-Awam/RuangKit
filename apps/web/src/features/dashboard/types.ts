import type { AppState, DashboardWidget } from '@ruangkit/contracts';
import type { NavTab } from '../../shared/navigation.ts';

export interface DashboardViewProps {
  state: AppState;
  accountId: string;
  selectedRoomId: string | 'all';
  onSelectRoom: (roomId: string | 'all') => void;
  onOpenRoomManager: () => void;
  customizeMode: boolean;
  onToggleCustomize: () => void;
  onOpenAddWidget: () => void;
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
  onOpenMqttConnect: () => void;
  onSyncCore: (coreId?: string) => void;
  onNavigate: (tab: NavTab) => void;
}
