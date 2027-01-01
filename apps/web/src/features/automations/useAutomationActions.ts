import { useCallback } from 'react';
import type { AutomationRule, Scene, WsClientAction } from '@ruangkit/contracts';

export function useAutomationActions(
  send: (action: WsClientAction, data?: Record<string, unknown>) => string | undefined
) {
  return {
    toggleAutomation: useCallback((ruleId: string) => send('automation:toggle', { ruleId }), [send]),
    testRunAutomation: useCallback((ruleId: string) => send('automation:test', { ruleId }), [send]),
    addAutomation: useCallback(
      (rule: Omit<AutomationRule, 'id'>) => send('automation:add', rule as unknown as Record<string, unknown>),
      [send]
    ),
    updateAutomation: useCallback(
      (ruleId: string, rule: Omit<AutomationRule, 'id'>) =>
        send('automation:update', { ...rule, ruleId } as unknown as Record<string, unknown>),
      [send]
    ),
    deleteAutomation: useCallback(
      (ruleId: string) => send('automation:delete', { ruleId }),
      [send]
    ),
    runScene: useCallback((sceneId: string) => send('scene:run', { sceneId }), [send]),
    addScene: useCallback(
      (scene: Omit<Scene, 'id'>) => send('scene:add', scene as unknown as Record<string, unknown>),
      [send]
    ),
    updateScene: useCallback(
      (sceneId: string, scene: Omit<Scene, 'id'>) =>
        send('scene:update', { ...scene, sceneId } as unknown as Record<string, unknown>),
      [send]
    ),
    deleteScene: useCallback(
      (sceneId: string) => send('scene:delete', { sceneId }),
      [send]
    ),
  };
}
