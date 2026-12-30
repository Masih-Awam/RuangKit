import { useCallback } from 'react';
import type { AutomationRule, WsClientAction } from '@ruangkit/contracts';

export function useAutomationActions(
  send: (action: WsClientAction, data?: Record<string, unknown>) => void
) {
  return {
    toggleAutomation: useCallback((ruleId: string) => send('automation:toggle', { ruleId }), [send]),
    testRunAutomation: useCallback((ruleId: string) => send('automation:test', { ruleId }), [send]),
    addAutomation: useCallback(
      (rule: Omit<AutomationRule, 'id'>) => send('automation:add', rule),
      [send]
    ),
    deleteAutomation: useCallback(
      (ruleId: string) => send('automation:delete', { ruleId }),
      [send]
    ),
  };
}
