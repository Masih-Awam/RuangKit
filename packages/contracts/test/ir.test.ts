import { describe, it, expect } from 'vitest';
import {
  TUYA_IR_PROFILE_WIFI_SYSTEM,
  TUYA_IR_OPERATION_STATES,
  isTuyaIrTerminalState,
  tuyaIrCleanupPending,
} from '../src/ir.ts';

describe('Tuya IR contracts', () => {
  it('defines explicit profile/states and cleanup-only remediation predicate', () => {
    expect(TUYA_IR_PROFILE_WIFI_SYSTEM).toBe('wifi_system_dp201_202_v1');
    expect(TUYA_IR_OPERATION_STATES).toContain('cleaning');
    expect(isTuyaIrTerminalState('completed')).toBe(true);
    expect(isTuyaIrTerminalState('waiting')).toBe(false);
    expect(tuyaIrCleanupPending({ state: 'completed', cleanupRequired: true })).toBe(true);
    expect(tuyaIrCleanupPending({ state: 'waiting', cleanupRequired: true })).toBe(false);
    expect(tuyaIrCleanupPending({ state: 'failed', cleanupRequired: false })).toBe(false);
  });
});
