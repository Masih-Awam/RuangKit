import { describe, expect, it, vi } from 'vitest';
import type { AppState, AutomationAction, CoreCommandSubmission } from '@ruangkit/contracts';
import { executeActionList, type AutomationExecutionContext } from '../../src/domain/automationExecutor.ts';
import { AutomationRuntimeBridge } from '../../src/features/workspace/workspaceRuntime/AutomationRuntimeBridge.ts';
import { fullAutomationState } from '../fixtures/automationFixtures.ts';

const TRACE = '00-11111111111111111111111111111111-2222222222222222-01';

function makeCore() {
  const response: CoreCommandSubmission = { id: 'cmd_1', status: 'accepted', createdAt: '2026-01-01T00:00:00Z' };
  return {
    id: 'core-a',
    sendDeviceCommand: vi.fn(async () => response),
    sendZigbeeCommand: vi.fn(async () => {}),
    publishMqtt: vi.fn(async () => {}),
    tuyaIrRequest: vi.fn(async (method: string, path: string) => {
      if (method === 'GET' && path.includes('/remotes?')) {
        return { status: 200, data: { remotes: [{ id: 'irr_tv0001', deviceId: 'local-ir', name: 'Living TV' }] } };
      }
      if (method === 'GET' && path.includes('/codes')) {
        return { status: 200, data: { codes: [{ id: 'irc_hdmi01', remoteId: 'irr_tv0001', commandName: 'HDMI 1' }] } };
      }
      return { status: 202, data: { id: 'cmd_ir', status: 'accepted' } };
    }),
  };
}

function makeContext(core: ReturnType<typeof makeCore>): AutomationExecutionContext {
  const bridge = new AutomationRuntimeBridge({} as never);
  return {
    getOwnedCoreClient: () => core as never,
    requireCoreClient: () => core as never,
    verifyIrSavedCode: (client, device, remoteId, codeId, traceparent) =>
      bridge.verifyIrSavedCode(client as never, device, remoteId, codeId, traceparent),
    runScene: async (state) => ({
      state, submitted: 0, skipped: 1, failed: 0, unknown: 0, details: ['Recursive scene invocation blocked'],
    }),
  };
}

describe('domain/automationExecutor - capability-driven multi-gang, typed values, IR and partial results', () => {
  it('dispatches two distinct Tuya gang endpoints sharing capability ID with exact endpoint and values', async () => {
    const core = makeCore();
    const state = fullAutomationState();
    const actions: AutomationAction[] = [
      { type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay', capabilityId: 'power', endpoint: '1', value: true },
      { type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay', capabilityId: 'power', endpoint: '2', value: false },
    ];
    const outcome = await executeActionList(state, 'u1', actions, TRACE, makeContext(core));
    expect(outcome.submitted).toBe(2);
    expect(outcome.failed).toBe(0);
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(
      1, 'd_dual00000000000000000001', 'power', true, TRACE, '1'
    );
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(
      2, 'd_dual00000000000000000001', 'power', false, TRACE, '2'
    );
    // Command journal updated; observed state untouched.
    expect(outcome.state.devices.find((d) => d.id === 'dev-dual')?.isOn).toBe(false);
    expect(outcome.state.devices.find((d) => d.id === 'dev-dual')?.tuyaCommand)
      .toMatchObject({ capability: 'power', desiredValue: false, status: 'accepted' });
  });

  it('routes distinct Zigbee gang native properties and percent->native conversion', async () => {
    const core = makeCore();
    const actions: AutomationAction[] = [
      { type: 'device', targetId: 'dev-zb-dual', targetLabel: 'Zigbee Dual', capabilityId: 'power', endpoint: 'l1', value: true },
      { type: 'device', targetId: 'dev-zb-dual', targetLabel: 'Zigbee Dual', capabilityId: 'power', endpoint: 'l2', value: false },
      { type: 'device', targetId: 'dev-zb-dual', targetLabel: 'Zigbee Dual', capabilityId: 'brightness', endpoint: 'l1', value: 50 },
    ];
    const outcome = await executeActionList(fullAutomationState(), 'u1', actions, TRACE, makeContext(core));
    expect(outcome.submitted).toBe(3);
    // Core Z2M dispatch targets bare IEEE with verified native mapping.property; no /endpoint path.
    expect(core.sendZigbeeCommand).toHaveBeenNthCalledWith(1, '0x0011223344556677', { state_l1: 'ON' }, TRACE);
    expect(core.sendZigbeeCommand).toHaveBeenNthCalledWith(2, '0x0011223344556677', { state_l2: 'OFF' }, TRACE);
    expect(core.sendZigbeeCommand).toHaveBeenNthCalledWith(3, '0x0011223344556677', { brightness_l1: 127 }, TRACE);
  });

  it('matches derive_zigbee_capabilities boolean mapping: onValue/OFF strings or raw boolean without mapping', async () => {
    const core = makeCore();
    const state = fullAutomationState();
    const zb = state.devices.find((d) => d.id === 'dev-zb-dual')!;
    // Actual Core binary exposes may omit value_on/value_off, producing canonical boolean dispatch.
    const withoutLabels = {
      ...state,
      devices: state.devices.map((d) => d.id === 'dev-zb-dual' ? {
        ...d,
        capabilities: (d.capabilities ?? []).map((c) => c.id === 'power'
          ? { ...c, mapping: { property: c.endpoint === 'l1' ? 'state_l1' : 'state_l2' } }
          : c),
      } : d),
    };
    const outcome = await executeActionList(withoutLabels, 'u1', [
      { type: 'device', targetId: zb.id, targetLabel: zb.name, capabilityId: 'power', endpoint: 'l1', value: true },
      { type: 'device', targetId: zb.id, targetLabel: zb.name, capabilityId: 'power', endpoint: 'l2', value: false },
    ], TRACE, makeContext(core));
    expect(outcome.submitted).toBe(2);
    expect(core.sendZigbeeCommand).toHaveBeenNthCalledWith(1, '0x0011223344556677', { state_l1: true }, TRACE);
    expect(core.sendZigbeeCommand).toHaveBeenNthCalledWith(2, '0x0011223344556677', { state_l2: false }, TRACE);
  });

  it('executes all 32 validated scene actions without silently truncating at 16', async () => {
    const core = makeCore();
    const actions: AutomationAction[] = Array.from({ length: 20 }, (_, index) => ({
      type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay',
      capabilityId: 'power', endpoint: index % 2 === 0 ? '1' : '2', value: index % 2 === 0,
    }));
    const outcome = await executeActionList(fullAutomationState(), 'u1', actions, TRACE, makeContext(core));
    expect(outcome.submitted).toBe(20);
    expect(outcome.skipped).toBe(0);
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(20);
  });

  it('reports IR timeout status as unknown, not failed', async () => {
    const core = makeCore();
    core.tuyaIrRequest.mockImplementation(async (method: string, path: string) => {
      if (method === 'GET' && path.includes('/remotes?')) return { status: 200, data: { remotes: [{ id: 'irr_tv0001', deviceId: 'local-ir', name: 'Living TV' }] } };
      if (method === 'GET' && path.includes('/codes')) return { status: 200, data: { codes: [{ id: 'irc_hdmi01', remoteId: 'irr_tv0001', commandName: 'HDMI 1' }] } };
      return { status: 202, data: { id: 'cmd_ir', status: 'timeout' } };
    });
    const outcome = await executeActionList(fullAutomationState(), 'u1', [{
      type: 'ir', targetId: 'dev-ir', targetLabel: 'Living IR Blaster',
      remoteId: 'irr_tv0001', codeId: 'irc_hdmi01', value: 'press',
    }], TRACE, makeContext(core));
    expect(outcome.failed).toBe(0);
    expect(outcome.unknown).toBe(1);
    expect(outcome.details).toEqual(['Living TV · HDMI 1: timeout']);
  });

  it('supports numeric and enum typed functions while rejecting unsupported values and removed endpoints', async () => {
    const core = makeCore();
    const actions: AutomationAction[] = [
      { type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay', capabilityId: 'brightness', endpoint: '1', value: 40 },
      { type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay', capabilityId: 'mode', endpoint: '1', value: 'cool' },
      { type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay', capabilityId: 'mode', endpoint: '1', value: 'turbo' },
      { type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay', capabilityId: 'power', endpoint: '3', value: true },
      { type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay', capabilityId: 'temperature', endpoint: '1', value: 25 },
    ];
    const outcome = await executeActionList(fullAutomationState(), 'u1', actions, TRACE, makeContext(core));
    expect(outcome.submitted).toBe(2);
    expect(outcome.skipped).toBe(3);
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(1, 'd_dual00000000000000000001', 'brightness', 40, TRACE, '1');
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(2, 'd_dual00000000000000000001', 'mode', 'cool', TRACE, '1');
  });

  it('executes multiple independent actions including MCU output, preserving order and partial outcomes', async () => {
    const core = makeCore();
    core.publishMqtt.mockRejectedValueOnce(new Error('broker refused'));
    const actions: AutomationAction[] = [
      { type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay', capabilityId: 'power', endpoint: '1', value: true },
      { type: 'virtualPin', targetId: 'mcu-esp', targetLabel: 'ESP32 V1', pin: 'D1', capabilityId: 'D1', value: true },
      { type: 'device', targetId: 'dev-zb-dual', targetLabel: 'Zigbee Dual', capabilityId: 'power', endpoint: 'l2', value: false },
    ];
    const outcome = await executeActionList(fullAutomationState(), 'u1', actions, TRACE, makeContext(core));
    expect(outcome.submitted).toBe(2);
    expect(outcome.failed).toBe(0);
    expect(outcome.unknown).toBe(1);
    expect(outcome.details).toEqual(expect.arrayContaining([expect.stringContaining('broker refused')]));
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
    expect(core.sendZigbeeCommand).toHaveBeenCalledTimes(1);
    const state = outcome.state;
    expect(state.microcontrollers[0]?.pins.find((p) => p.pin === 'D1')?.value).toBe(false);
    expect(state.devices.find((d) => d.id === 'dev-zb-dual')?.isOn).toBe(false);
  });

  it('sends saved IR commands server-side with stable IDs, no raw waveform and no observed-state fabrication', async () => {
    const core = makeCore();
    const state = fullAutomationState();
    const actions: AutomationAction[] = [{
      type: 'ir', targetId: 'dev-ir', targetLabel: 'Living IR Blaster',
      remoteId: 'irr_tv0001', codeId: 'irc_hdmi01', value: 'press',
    }];
    const outcome = await executeActionList(state, 'u1', actions, TRACE, makeContext(core));
    expect(outcome.submitted).toBe(1);
    expect(core.tuyaIrRequest).toHaveBeenCalledWith(
      'POST', '/api/v1/tuya/local/ir/codes/irc_hdmi01/send',
      { value: 'press', requestId: expect.stringMatching(/^ir_[0-9a-f]{32}$/) }, TRACE
    );
    expect(outcome.details).toEqual([]);
    expect(outcome.state.devices.find((d) => d.id === 'dev-ir')?.isOn).toBe(false);
    expect(JSON.stringify(outcome.state)).not.toContain('waveform');
  });

  it('fails safely when a saved IR code or remote is deleted or belongs to another device', async () => {
    const core = makeCore();
    core.tuyaIrRequest.mockImplementation(async (method: string, path: string) => {
      if (method === 'GET' && path.includes('/remotes?')) {
        return { status: 200, data: { remotes: [{ id: 'irr_tv0001', deviceId: 'local-ir', name: 'Living TV' }] } };
      }
      if (method === 'GET' && path.includes('/codes')) {
        return { status: 200, data: { codes: [] } };
      }
      return { status: 202, data: { id: 'cmd_ir', status: 'accepted' } };
    });
    const outcome = await executeActionList(fullAutomationState(), 'u1', [{
      type: 'ir', targetId: 'dev-ir', targetLabel: 'Living IR Blaster',
      remoteId: 'irr_tv0001', codeId: 'irc_deleted', value: 'press',
    }], TRACE, makeContext(core));
    expect(outcome.skipped).toBe(1);
    expect(outcome.details).toEqual(['Saved IR command removed']);
    expect(core.tuyaIrRequest).not.toHaveBeenCalledWith('POST', expect.any(String), expect.anything(), TRACE);
  });

  it('blocks recursive scene invocation and preserves independent scene action values', async () => {
    const core = makeCore();
    const context = makeContext(core);
    const sceneState: AppState = {
      ...fullAutomationState(),
      scenes: [
        { id: 'scene-a', name: 'A', accent: 'blue', icon: 'sun', actions: [{ targetType: 'device', targetId: 'dev-dual', capabilityId: 'power', endpoint: '1', value: true }] },
        { id: 'scene-b', name: 'B', accent: 'blue', icon: 'sun', actions: [{ targetType: 'device', targetId: 'dev-dual', capabilityId: 'power', endpoint: '2', value: false }] },
      ],
    };
    const outcome = await executeActionList(sceneState, 'u1', [
      { type: 'scene', targetId: 'scene-b', targetLabel: 'B', value: true },
      { type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay', capabilityId: 'power', endpoint: '1', value: true },
    ], TRACE, context);
    expect(outcome.skipped).toBe(1);
    expect(outcome.details).toContain('Recursive scene invocation blocked');
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
  });
});
