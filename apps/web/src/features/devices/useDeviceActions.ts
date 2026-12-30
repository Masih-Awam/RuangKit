import { useCallback } from 'react';
import type {
  DeviceCategory,
  DeviceGroup,
  IntegrationProtocol,
  WsClientAction,
} from '@ruangkit/contracts';

export function useDeviceActions(
  send: (action: WsClientAction, data?: Record<string, unknown>) => void
) {
  return {
    toggleDevice: useCallback(
      (deviceId: string, source?: string) => send('device:toggle', { deviceId, source }),
      [send]
    ),
    setDeviceLevel: useCallback(
      (deviceId: string, level: number) => send('device:level', { deviceId, level }),
      [send]
    ),
    toggleFavoriteDevice: useCallback(
      (deviceId: string) => send('device:favorite', { deviceId }),
      [send]
    ),
    deleteDevice: useCallback((deviceId: string) => send('device:delete', { deviceId }), [send]),
    provisionDevice: useCallback(
      (payload: {
        name: string;
        roomId: string;
        category: DeviceCategory;
        protocol: IntegrationProtocol;
        coreId?: string;
        mqttTopic?: string;
        commandTopic?: string;
        wattage?: number;
        addAsFavorite?: boolean;
      }) => send('device:provision', payload),
      [send]
    ),
    toggleGroup: useCallback((groupId: string) => send('group:toggle', { groupId }), [send]),
    addDeviceGroup: useCallback(
      (group: Omit<DeviceGroup, 'id'>) => send('group:add', group),
      [send]
    ),
    deleteDeviceGroup: useCallback((groupId: string) => send('group:delete', { groupId }), [send]),
    switchTuyaMode: useCallback(
      (deviceId: string, mode: 'cloud' | 'local') => send('tuya:mode:switch', { deviceId, mode }),
      [send]
    ),
  };
}
