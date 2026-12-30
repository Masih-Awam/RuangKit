import type { AppState, NavTab } from '../../../types/iot';

export interface DashboardViewProps {
  state: AppState;
  selectedRoomId: string | 'all';
  onSelectRoom: (roomId: string | 'all') => void;
  onOpenRoomManager: () => void;
  customizeMode: boolean;
  onToggleCustomize: () => void;
  onOpenAddWidget: () => void;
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
