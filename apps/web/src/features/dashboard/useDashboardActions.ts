import { useCallback } from 'react';
import type {
  DashboardWidget,
  Scene,
  SecurityMode,
  WsClientAction,
} from '@ruangkit/contracts';

export function useDashboardActions(
  send: (action: WsClientAction, data?: Record<string, unknown>) => void
) {
  return {
    adjustThermostat: useCallback(
      (deltaOrValue: number, isAbsolute = false) =>
        send('thermostat:set', { deltaOrValue, isAbsolute }),
      [send]
    ),
    toggleThermostat: useCallback(() => send('thermostat:toggle'), [send]),
    setSecurityMode: useCallback((mode: SecurityMode) => send('security:set', { mode }), [send]),
    updateVirtualPin: useCallback(
      (mcuId: string, pinName: string, value: number | boolean | string) =>
        send('mcu:pin:set', { mcuId, pinName, value }),
      [send]
    ),
    addWidget: useCallback(
      (widget: Omit<DashboardWidget, 'id'>) => send('widget:add', widget),
      [send]
    ),
    updateWidget: useCallback(
      (widgetId: string, patch: Partial<Omit<DashboardWidget, 'id' | 'mcuId' | 'virtualPin' | 'type'>>) =>
        send('widget:update', { widgetId, ...patch }),
      [send]
    ),
    removeWidget: useCallback((widgetId: string) => send('widget:delete', { widgetId }), [send]),
    runScene: useCallback((sceneId: string) => send('scene:run', { sceneId }), [send]),
    addScene: useCallback((scene: Omit<Scene, 'id'>) => send('scene:add', scene), [send]),
    deleteScene: useCallback((sceneId: string) => send('scene:delete', { sceneId }), [send]),
  };
}
