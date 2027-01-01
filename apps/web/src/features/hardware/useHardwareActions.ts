import { useCallback } from 'react';
import type { WsClientAction } from '@ruangkit/contracts';

export function useHardwareActions(
  send: (action: WsClientAction, data?: Record<string, unknown>) => string | undefined
) {
  return {
    publishMqtt: useCallback(
      (topic: string, payload: Record<string, unknown>, coreId?: string) =>
        send('mqtt:publish', { topic, payload, coreId }),
      [send]
    ),
    configureCloudMqtt: useCallback(
      (payload: {
        brokerUrl: string;
        username?: string;
        password?: string;
        clientGroup?: string;
        useSharedSub?: boolean;
      }) => send('cloud-mqtt:configure', payload),
      [send]
    ),
    syncCloudMqtt: useCallback((coreKey?: string) => send('cloud-mqtt:sync', { coreKey }), [send]),
    startZigbeePermitJoin: useCallback(
      (coreId?: string) => send('zigbee:permit-join', { coreId }),
      [send]
    ),
  };
}
