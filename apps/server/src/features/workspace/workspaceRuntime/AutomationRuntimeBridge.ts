import type { AppState, AutomationRule } from '@ruangkit/contracts';
import { AppError } from '../../../domain/errors.ts';
import type { CoreStateSnapshot, IRuangKitCoreClient } from '../../../domain/ports.ts';
import {
  executeActionList,
  type ActionOutcome,
  type AutomationExecutionContext,
  type IrCodeVerification,
} from '../../../domain/automationExecutor.ts';
import {
  evaluateObservationRules,
  executeAutomationActions,
  type ObservedSourceScope,
} from '../../automations/AutomationEvaluator.ts';
import { AutomationScheduler } from '../../automations/AutomationScheduler.ts';
import { isSafeAutomationRule } from './helpers.ts';
import { runWorkspaceSceneWithOutcome } from '../../presentation/WorkspacePresentationCommands.ts';
import { extractMetricsFromCloudStatus, extractMetricsFromLocalDps } from '../../telemetry/tuyaMapper.ts';
export interface AutomationRuntimeHost {
  readonly workspaceRepo: {
    get(userId: string): Promise<AppState | undefined>;
    set(userId: string, state: AppState): Promise<void>;
    entries(): Promise<Array<{ userId: string; state: AppState }>>;
  };
  hub: { broadcastWorkspaceState(userId: string, state: AppState, traceparent?: string): void } | null;
  withUserMutation<T>(userId: string, operation: () => Promise<T>): Promise<T>;
  allowAutomationRun(userId: string, ruleId: string): boolean;
  getOwnedCoreClient(userId: string, coreId: string): IRuangKitCoreClient | undefined;
  requireCoreClient(userId: string, coreId: string): IRuangKitCoreClient;
}

/** Wires shared automation validation/evaluation/execution to the workspace runtime without feature cycles. */
export class AutomationRuntimeBridge {
  readonly scheduler: AutomationScheduler;
  readonly context: AutomationExecutionContext;
  private readonly lastObservationAt = new Map<string, number>();

  constructor(private readonly runtime: AutomationRuntimeHost) {
    this.context = {
      getOwnedCoreClient: (userId, coreId) => runtime.getOwnedCoreClient(userId, coreId ?? ''),
      requireCoreClient: (userId, coreId) => runtime.requireCoreClient(userId, coreId),
      verifyIrSavedCode: (core, device, remoteId, codeId, traceparent) =>
        this.verifyIrSavedCode(core, device, remoteId, codeId, traceparent),
      runScene: async (state, userId, sceneId, traceparent, depth) =>
        (await runWorkspaceSceneWithOutcome(state, userId, sceneId, traceparent, this.context, depth)).outcome,
    };
    this.scheduler = new AutomationScheduler({
      entries: () => runtime.workspaceRepo.entries(),
      withUserMutation: (userId, operation) => runtime.withUserMutation(userId, operation),
      getState: (userId) => runtime.workspaceRepo.get(userId),
      setState: (userId, state) => runtime.workspaceRepo.set(userId, state),
      executeDueRule: (state, userId, rule, traceparent) =>
        this.executeRule(userId, state, rule, traceparent, false).then((res) => res.state),
      onState: (userId, state) => runtime.hub?.broadcastWorkspaceState(userId, state),
    });
  }

  /** Authorized local Core library lookup; never contacts vendor cloud. */
  async verifyIrSavedCode(
    core: IRuangKitCoreClient,
    device: AppState['devices'][number],
    remoteId: string,
    codeId: string,
    traceparent: string
  ): Promise<IrCodeVerification> {
    const remotesResponse = await core.tuyaIrRequest<{
      remotes?: Array<{ id: string; deviceId?: string; name?: string }>;
    }>('GET', `/api/v1/tuya/local/ir/remotes?deviceId=${encodeURIComponent(device.tuyaDeviceId!)}`, undefined, traceparent);
    const remote = remotesResponse.data?.remotes?.find((entry) =>
      entry.id === remoteId && (entry.deviceId === undefined || entry.deviceId === device.tuyaDeviceId)
    );
    if (!remote) throw new AppError(404, 'Not Found', 'Saved IR remote not found.', 'ir-remote-not-found');
    const codesResponse = await core.tuyaIrRequest<{
      codes?: Array<{ id: string; remoteId?: string; commandName?: string }>;
    }>('GET', `/api/v1/tuya/local/ir/remotes/${encodeURIComponent(remoteId)}/codes`, undefined, traceparent);
    const code = codesResponse.data?.codes?.find((entry) =>
      entry.id === codeId && (entry.remoteId === undefined || entry.remoteId === remoteId)
    );
    if (!code) throw new AppError(404, 'Not Found', 'Saved IR command not found.', 'ir-code-not-found');
    return { remoteLabel: remote.name, codeLabel: code.commandName };
  }

  /** Returns true only for strictly newer authoritative ingress observations for the same rule/source. */
  acceptFreshObservation(key: string, observedAtIso: string): boolean {
    const ts = Date.parse(observedAtIso);
    if (!Number.isFinite(ts)) return false;
    const previous = this.lastObservationAt.get(key);
    if (previous !== undefined && ts <= previous) return false;
    if (this.lastObservationAt.size >= 4096) {
      const cutoff = ts - 3_600_000;
      for (const [entry, at] of this.lastObservationAt) {
        if (at < cutoff) this.lastObservationAt.delete(entry);
      }
      while (this.lastObservationAt.size >= 4096) {
        const oldest = this.lastObservationAt.keys().next().value;
        if (oldest === undefined) break;
        this.lastObservationAt.delete(oldest);
      }
    }
    this.lastObservationAt.set(key, ts);
    return true;
  }

  snapshotObservationScope(
    state: AppState,
    snapshot: CoreStateSnapshot | undefined,
    coreId: string
  ): ObservedSourceScope & { targetIds: Set<string> } {
    const targetIds = new Set<string>();
    const timestampsByTarget = new Map<string, string>();
    const observedKeysByTarget = new Map<string, Set<string>>();
    if (!snapshot) return { coreId, targetIds, timestampsByTarget, observedKeysByTarget };
    for (const pkt of Array.isArray(snapshot.mqttPackets) ? snapshot.mqttPackets : []) {
      if (!pkt?.receivedAtIso || typeof pkt.payloadText !== 'string') continue;
      let keys: string[] = [];
      try {
        const parsed = JSON.parse(pkt.payloadText) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          keys = Object.keys(parsed as Record<string, unknown>);
        }
      } catch {
        continue;
      }
      if (keys.length === 0) continue;
      for (const d of state.devices) {
        if (d.coreId === coreId && d.mqttTopic === pkt.topic) {
          targetIds.add(d.id);
          timestampsByTarget.set(d.id, pkt.receivedAtIso);
          observedKeysByTarget.set(d.id, new Set(keys));
        }
      }
      for (const m of state.microcontrollers) {
        if (m.coreId === coreId && m.mqttTopic === pkt.topic) {
          targetIds.add(m.id);
          timestampsByTarget.set(m.id, pkt.receivedAtIso);
          observedKeysByTarget.set(m.id, new Set(keys));
        }
      }
    }
    for (const zb of Array.isArray(snapshot.zigbeeDevices) ? snapshot.zigbeeDevices : []) {
      if (!zb?.receivedAtIso || !zb.metrics || typeof zb.metrics !== 'object') continue;
      const keys = Object.keys(zb.metrics);
      if (keys.length === 0) continue;
      const dev = state.devices.find((d) => d.coreId === coreId && d.ieeeAddress === zb.ieeeAddress);
      if (dev) {
        targetIds.add(dev.id);
        timestampsByTarget.set(dev.id, zb.receivedAtIso);
        observedKeysByTarget.set(dev.id, new Set(keys));
      }
    }
    for (const tuya of Array.isArray(snapshot.tuyaDevices) ? snapshot.tuyaDevices : []) {
      if (!tuya?.lastSuccessAt || !tuya.dps || typeof tuya.dps !== 'object') continue;
      const keys = Object.keys(extractMetricsFromLocalDps(tuya.dps).metrics);
      if (keys.length === 0) continue;
      const dev = state.devices.find((d) =>
        d.coreId === coreId && d.tuyaDeviceId === tuya.deviceId && (d.tuyaSource ?? d.tuyaMode) === 'local'
      );
      if (dev) {
        targetIds.add(dev.id);
        timestampsByTarget.set(dev.id, tuya.lastSuccessAt);
        observedKeysByTarget.set(dev.id, new Set(keys));
      }
    }
    for (const cloud of Array.isArray(snapshot.tuyaCloudDevices) ? snapshot.tuyaCloudDevices : []) {
      if (!cloud?.updatedAtIso || !Array.isArray(cloud.status)) continue;
      const keys = Object.keys(extractMetricsFromCloudStatus(cloud.status).metrics);
      if (keys.length === 0) continue;
      const dev = state.devices.find((d) =>
        d.coreId === coreId && d.tuyaDeviceId === cloud.id && (d.tuyaSource ?? d.tuyaMode) === 'cloud'
      );
      if (dev) {
        targetIds.add(dev.id);
        timestampsByTarget.set(dev.id, cloud.updatedAtIso);
        observedKeysByTarget.set(dev.id, new Set(keys));
      }
    }
    return { coreId, targetIds, timestampsByTarget, observedKeysByTarget };
  }

  evaluateObservations(
    userId: string,
    before: AppState,
    after: AppState,
    traceparent: string,
    observedAtIso?: string,
    coreId?: string,
    scope?: ObservedSourceScope
  ): Promise<AppState> {
    return evaluateObservationRules(before, after, userId, traceparent, {
      allowAutomationRun: (id, ruleId) => this.runtime.allowAutomationRun(id, ruleId),
      acceptFreshObservation: (key, iso) => this.acceptFreshObservation(key, iso),
      context: this.context,
      executeActions: async (state, id, rule, trace, manual, context) =>
        this.executeRule(id, state, rule, trace, manual, context),
    }, observedAtIso, coreId, scope);
  }

  runActions(
    state: AppState,
    userId: string,
    actions: Parameters<typeof executeActionList>[2],
    traceparent: string,
    context: AutomationExecutionContext = this.context
  ): Promise<ActionOutcome> {
    return executeActionList(state, userId, actions, traceparent, context);
  }

  executeRule(
    userId: string,
    state: AppState,
    rule: AutomationRule,
    traceparent: string,
    manual = true,
    context: AutomationExecutionContext = this.context
  ): Promise<{ state: AppState; outcome: ActionOutcome }> {
    if (!isSafeAutomationRule(rule)) return Promise.resolve({
      state,
      outcome: { state, submitted: 0, skipped: 1, failed: 0, unknown: 0, details: ['Invalid rule'] },
    });
    return executeAutomationActions(state, userId, rule, traceparent, manual, context,
      (current, id, actions, trace, ctx) => this.runActions(current, id, actions, trace, ctx)
    );
  }
}
