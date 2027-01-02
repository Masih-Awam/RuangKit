import { useCallback } from 'react';
import type {
  DeviceCategory,
  DeviceGroup,
  IntegrationProtocol,
  TuyaLocalVersion,
  TuyaRegion,
  WsClientAction,
} from '@ruangkit/contracts';

export function useDeviceActions(
  send: (action: WsClientAction, data?: Record<string, unknown>) => string | undefined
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
    updateDevice: useCallback((deviceId: string, name?: string, roomId?: string) => send('device:update', { deviceId, name, roomId }), [send]),
    reimportDevice: useCallback((payload: { key: string; forceReimport: true; name?: string; roomId?: string; commandTopic?: string }) =>
      send('device:reimport', payload), [send]),
    provisionDevice: useCallback(
      (payload: {
        name: string;
        roomId: string;
        category: DeviceCategory;
        protocol: IntegrationProtocol;
        coreId?: string;
        mqttTopic?: string;
        commandTopic?: string;
        commandKey?: string;
        commandMapping?: { power?: string; level?: string; levelScale?: number };
        powerContract?: 'state';
        wattage?: number;
        addAsFavorite?: boolean;
      }) => send('device:provision', payload),
      [send]
    ),
    toggleGroup: useCallback((groupId: string) => send('group:toggle', { groupId }), [send]),
    refreshCloudDevice: useCallback(
      (deviceId: string, force = false) => send('tuya:cloud:refresh', { deviceId, force }),
      [send]
    ),
    syncCloud: useCallback(
      (coreId?: string) => send('tuya:cloud:sync', coreId ? { coreId } : {}),
      [send]
    ),
    configureTuyaCloud: useCallback(
      (payload: {
        coreId?: string;
        region: TuyaRegion;
        clientId: string;
        clientSecret: string;
        uid?: string;
      }) => send('tuya:cloud:configure', payload),
      [send]
    ),
    discoverTuyaLocal: useCallback(
      (coreId?: string, options?: { subnet?: string; forceScan?: boolean }) =>
        send('tuya:local:discover', {
          ...(coreId ? { coreId } : {}),
          ...(options?.subnet?.trim() ? { subnet: options.subnet.trim() } : {}),
          ...(options?.forceScan ? { forceScan: true } : {}),
        }),
      [send]
    ),
    connectTuyaLocal: useCallback(
      (payload: {
        coreId?: string;
        deviceId: string;
        localKey?: string;
        ip?: string;
        version: TuyaLocalVersion;
        name?: string;
        roomId?: string;
        category?: DeviceCategory;
        dpIndex?: number;
        dpCode?: string;
        importCloudKey?: boolean;
        irProfile?: string;
        forceReimport?: true;
      }) => send('tuya:local:connect', payload),
      [send]
    ),
    addDeviceGroup: useCallback(
      (group: Omit<DeviceGroup, 'id'>) => send('group:add', group),
      [send]
    ),
    deleteDeviceGroup: useCallback((groupId: string) => send('group:delete', { groupId }), [send]),
  };
}
