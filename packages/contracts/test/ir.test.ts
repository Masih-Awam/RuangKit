import { describe, it, expect } from 'vitest';
import {
  TUYA_IR_PROFILE_WIFI_SYSTEM,
  TUYA_IR_OPERATION_STATES,
  isTuyaIrTerminalState,
  tuyaIrCleanupPending,
  type CoreCapabilityContract,
  type CoreCommandViewContract,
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
    const action: CoreCapabilityContract = {
      id: 'ir_irc_1', kind: 'action', access: 'write_only', valueType: 'string',
      displayName: 'Power', enum: ['press'],
    };
    const unknownCommand: CoreCommandViewContract = {
      id: 'cmd_1', deviceId: 'd_1', requestId: 'req_1', capability: 'ir_irc_1',
      value: 'press', status: 'unknown', errorCode: 'TUYA_UNKNOWN_OUTCOME',
      errorStage: 'write_ack', errorKind: 'unknown_outcome',
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-01T00:01:00Z',
    };
    expect(action.displayName).toBe('Power');
    expect(unknownCommand.errorKind).toBe('unknown_outcome');
    expect(unknownCommand.status).toBe('unknown');
  });
});
