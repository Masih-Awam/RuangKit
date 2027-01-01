import { describe, expect, it, vi } from 'vitest';
import type { CoreCommandSubmission } from '@ruangkit/contracts';
import {
  addWorkspaceScene,
  deleteWorkspaceScene,
  runWorkspaceScene,
  updateWorkspaceScene,
} from '../../../src/features/presentation/WorkspacePresentationCommands.ts';
import { fullAutomationState } from '../../fixtures/automationFixtures.ts';
import type { AutomationExecutionContext } from '../../../src/domain/automationExecutor.ts';

const TRACE = '00-11111111111111111111111111111111-2222222222222222-01';

function makeCore(submit: CoreCommandSubmission = { id: 'cmd_1', status: 'accepted' }) {
  return {
    id: 'core-a',
    sendDeviceCommand: vi.fn(async () => submit),
    sendZigbeeCommand: vi.fn(async () => {}),
    publishMqtt: vi.fn(async () => {}),
    tuyaIrRequest: vi.fn(async () => ({ status: 202, data: { status: 'accepted' } })),
  };
}

function makeContext(core: ReturnType<typeof makeCore>): AutomationExecutionContext {
  return {
    getOwnedCoreClient: () => core as never,
    requireCoreClient: () => core as never,
    verifyIrSavedCode: async () => ({ remoteLabel: 'Living TV', codeLabel: 'HDMI 1' }),
    runScene: async (state) => ({ state, submitted: 0, skipped: 1, failed: 0, unknown: 0, details: [] }),
  };
}

describe('features/presentation/WorkspacePresentationCommands - capability-driven scenes', () => {
  it('preserves independent multi-action values including two gang endpoints and saved IR', async () => {
    const core = makeCore();
    let state = addWorkspaceScene(fullAutomationState(), {
      name: 'Evening', accent: 'emerald', icon: 'moon',
      actions: [
        { targetType: 'device', targetId: 'dev-dual', capabilityId: 'power', endpoint: '1', value: true },
        { targetType: 'device', targetId: 'dev-dual', capabilityId: 'power', endpoint: '2', value: false },
        { targetType: 'device', targetId: 'dev-dual', capabilityId: 'brightness', endpoint: '1', value: 40 },
        { targetType: 'virtualPin', targetId: 'mcu-esp', virtualPin: 'D1', value: true },
        { targetType: 'ir', targetId: 'dev-ir', remoteId: 'irr_tv0001', codeId: 'irc_hdmi01', value: 'press' },
      ],
    });
    const id = state.scenes[0]!.id;
    expect(state.scenes[0]!.actions).toHaveLength(5);

    state = await runWorkspaceScene(state, 'u1', id, TRACE, makeContext(core));
    expect(state.lastCommandFeedback).toMatchObject({ action: 'scene:run', submitted: 5, skipped: 0, failed: 0 });
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(1, 'd_dual00000000000000000001', 'power', true, TRACE, '1');
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(2, 'd_dual00000000000000000001', 'power', false, TRACE, '2');
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(3, 'd_dual00000000000000000001', 'brightness', 40, TRACE, '1');
    expect(core.publishMqtt).toHaveBeenCalledWith('esp/v1/set', { pump: true }, TRACE);
    expect(core.tuyaIrRequest).toHaveBeenCalledWith(
      'POST', '/api/v1/tuya/local/ir/codes/irc_hdmi01/send',
      { value: 'press', requestId: expect.stringMatching(/^ir_/) }, TRACE
    );
    expect(state.scenes[0]!.lastTriggered).toBeTruthy();
    // Observed state never mutated by command submission.
    expect(state.devices.find((d) => d.id === 'dev-dual')?.isOn).toBe(false);
    expect(state.microcontrollers[0]?.pins.find((p) => p.pin === 'D1')?.value).toBe(false);
  });

  it('reports partial and all-failed outcomes honestly without success timestamp', async () => {
    const core = makeCore({ id: 'cmd_1', status: 'failed', errorCode: 'TUYA_COMMAND_REJECTED' });
    core.publishMqtt.mockRejectedValueOnce(new Error('broker offline'));
    let state = addWorkspaceScene(fullAutomationState(), {
      name: 'Mixed', accent: 'blue', icon: 'sun',
      actions: [
        { targetType: 'device', targetId: 'dev-dual', capabilityId: 'power', endpoint: '1', value: true },
        { targetType: 'virtualPin', targetId: 'mcu-esp', virtualPin: 'D1', value: false },
        { targetType: 'device', targetId: 'dev-dual', capabilityId: 'power', endpoint: '2', value: true },
      ],
    });
    const id = state.scenes[0]!.id;
    // Simulate a catalog change removing endpoint 2 after the scene was saved.
    state = {
      ...state,
      devices: state.devices.map((d) => d.id === 'dev-dual'
        ? { ...d, tuyaCapabilities: d.tuyaCapabilities?.filter((c) => c.endpoint !== '2'), capabilities: d.capabilities?.filter((c) => c.endpoint !== '2') }
        : d),
    };
    state = await runWorkspaceScene(state, 'u1', id, TRACE, makeContext(core));
    expect(state.lastCommandFeedback).toMatchObject({ submitted: 0, failed: 1, unknown: 1, skipped: 1 });
    expect(state.scenes[0]!.lastTriggered).toBeUndefined();
    expect(state.activityLogs[0]?.statusLabel).toContain('1 unknown');
  });

  it('reports ambiguous timeout submissions as unknown without claiming success', async () => {
    const core = makeCore({ id: 'cmd_1', status: 'timeout' });
    const state = addWorkspaceScene(fullAutomationState(), {
      name: 'Ambiguous', accent: 'blue', icon: 'sun',
      actions: [{ targetType: 'device', targetId: 'dev-dual', capabilityId: 'power', endpoint: '1', value: true }],
    });
    const result = await runWorkspaceScene(state, 'u1', state.scenes[0]!.id, TRACE, makeContext(core));
    expect(result.lastCommandFeedback).toMatchObject({ submitted: 0, failed: 0, unknown: 1 });
    expect(result.scenes[0]!.lastTriggered).toBeUndefined();
    expect(result.activityLogs[0]?.statusLabel).toBe('Unknown');
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid scenes at create/edit and preserves the existing scene on invalid edit', async () => {
    const state = addWorkspaceScene(fullAutomationState(), {
      name: 'Valid', accent: 'blue', icon: 'sun',
      actions: [{ targetType: 'device', targetId: 'dev-dual', capabilityId: 'power', endpoint: '1', value: true }],
    });
    const id = state.scenes[0]!.id;
    expect(() => addWorkspaceScene(state, { name: 'Bad', actions: [] })).toThrow(/at least one action/);
    expect(() => addWorkspaceScene(state, {
      name: 'Bad', actions: [{ targetType: 'device', targetId: 'dev-dual', capabilityId: 'temperature', endpoint: '1', value: 20 }],
    })).toThrow(/no longer available|not supported/i);
    expect(() => updateWorkspaceScene(state, { sceneId: id, name: 'Bad', actions: [] })).toThrow(/at least one action/);
    const updated = updateWorkspaceScene(state, {
      sceneId: id, name: 'Renamed',
      actions: [{ targetType: 'device', targetId: 'dev-dual', capabilityId: 'power', endpoint: '2', value: false }],
    });
    expect(updated.scenes[0]).toMatchObject({ id, name: 'Renamed' });
    expect(updated.scenes[0]!.actions[0]).toMatchObject({ endpoint: '2', value: false });
    expect(() => deleteWorkspaceScene(updated, 'missing')).toThrow(/not found/i);
  });
});
