import { randomUUID } from 'node:crypto';
import { nowIso } from '@ruangkit/contracts';
import type {
  TuyaDiscoveredLanDevice,
  TuyaDiscoveryDiagnostics,
} from '@ruangkit/contracts';
import { AppError } from '../../domain/errors.ts';
import type {
  ICloudMqttBridge,
  TuyaLanDiscoveryOptions,
  TuyaLanDiscoveryResult,
} from '../../domain/ports.ts';

export function parseHttpDiscoveryResponse(data: {
  devices?: TuyaDiscoveredLanDevice[];
  subnets?: string[];
  partialErrors?: string[];
  portDiagnostics?: Array<{ port: number; bound: boolean; errorCode?: string | null }>;
}): TuyaLanDiscoveryResult {
  const devices = Array.isArray(data.devices) ? data.devices : [];
  const diagnostics: TuyaDiscoveryDiagnostics = {
    subnets: Array.isArray(data.subnets) ? data.subnets : [],
    partialErrors: Array.isArray(data.partialErrors) ? data.partialErrors : [],
    portDiagnostics: Array.isArray(data.portDiagnostics) ? data.portDiagnostics : [],
    scannedAtIso: nowIso(),
  };
  return { devices, diagnostics };
}

export interface HttpDiscoveryPayload {
  devices?: TuyaDiscoveredLanDevice[];
  subnets?: string[];
  partialErrors?: string[];
  portDiagnostics?: Array<{ port: number; bound: boolean; errorCode?: string | null }>;
}

export function buildTuyaDiscoveryBody(options?: TuyaLanDiscoveryOptions): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (options?.subnet?.trim()) body.subnet = options.subnet.trim();
  if (options?.interface?.trim()) body.interface = options.interface.trim();
  if (typeof options?.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)) {
    body.timeoutMs = Math.min(25_000, Math.max(100, Math.trunc(options.timeoutMs)));
  }
  if (typeof options?.fast === 'boolean') body.fast = options.fast;
  if (options?.forceScan === true) body.forceScan = true;
  if (options?.scanSubnet?.trim()) body.scanSubnet = options.scanSubnet.trim();
  if (typeof options?.maxHosts === 'number' && Number.isFinite(options.maxHosts)) {
    body.maxHosts = options.maxHosts;
  }
  if (typeof options?.concurrency === 'number' && Number.isFinite(options.concurrency)) {
    body.concurrency = options.concurrency;
  }
  return body;
}

export async function discoverTuyaLanViaCloudMqtt(params: {
  cloudMqtt?: ICloudMqttBridge;
  coreKey?: string;
  coreName: string;
  ownerId?: string;
  traceparent: string;
  body: Record<string, unknown>;
  deadlineMs?: number;
  dispatchCloudCommand: (
    action: string,
    payload: Record<string, unknown>,
    traceparent: string
  ) => Promise<void>;
  onResult: (result: TuyaLanDiscoveryResult) => void;
}): Promise<TuyaLanDiscoveryResult> {
  const {
    cloudMqtt,
    coreKey,
    coreName,
    ownerId,
    traceparent,
    body,
    deadlineMs,
    dispatchCloudCommand,
    onResult,
  } = params;
  if (!cloudMqtt || !coreKey) {
    throw new AppError(
      400,
      'Cloud MQTT Unconfigured',
      `Core "${coreName}" needs Cloud MQTT.`,
      'cloud-mqtt-unconfigured'
    );
  }
  const requestId = randomUUID();
  const expectedTraceId = traceparent.split('-')[1] ?? '';
  const requestedTimeoutMs = typeof body.timeoutMs === 'number' ? body.timeoutMs : 10_000;
  const defaultBudgetMs = Math.min(requestedTimeoutMs + 7_000, 32_000);
  const waitMs = deadlineMs !== undefined ? deadlineMs - Date.now() : defaultBudgetMs;
  if (waitMs <= 0) {
    throw new AppError(
      504,
      'Tuya LAN Discovery Timeout',
      'Timed out waiting for Core discovery completion.',
      'tuya-discovery-timeout'
    );
  }
  const collected = new Map<string, TuyaDiscoveredLanDevice>();
  let sawUntaggedLegacyPacket = false;

  return new Promise<TuyaLanDiscoveryResult>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      unsubTelemetry();
      unsubAck();
    };
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const timer = setTimeout(() => {
      finish(() =>
        reject(
          sawUntaggedLegacyPacket
            ? new AppError(
                501,
                'Legacy Core Discovery Unsupported',
                'Core emitted untagged discovery packets without correlated completion. Upgrade Core or use direct HTTP transport.',
                'tuya-discovery-legacy-unsupported'
              )
            : new AppError(
                504,
                'Tuya LAN Discovery Timeout',
                'Timed out waiting for Core discovery completion.',
                'tuya-discovery-timeout'
              )
        )
      );
    }, waitMs);
    timer.unref?.();

    const unsubTelemetry = cloudMqtt.onTelemetry((incomingCoreKey, batch, workspaceId) => {
      if (incomingCoreKey !== coreKey) return;
      if (ownerId && workspaceId !== ownerId) return;
      for (const pkt of batch.packets) {
        if (pkt.kind === 'tuya_local_discovery' && pkt.device) {
          if (!pkt.requestId) {
            sawUntaggedLegacyPacket = true;
            continue; // Never mix untagged legacy packets into a correlated scan.
          }
          if (pkt.requestId !== requestId) continue;
          const key = pkt.device.id || (pkt.device.ip ? `tcp:${pkt.device.ip}` : '');
          if (key) collected.set(key, pkt.device);
        } else if (pkt.kind === 'tuya_local_discovery_complete') {
          if (!pkt.requestId) {
            sawUntaggedLegacyPacket = true;
            continue;
          }
          if (pkt.requestId !== requestId) continue;
          const devices = Array.from(collected.values());
          const diagnostics: TuyaDiscoveryDiagnostics = {
            subnets: Array.isArray(pkt.subnets) ? pkt.subnets : [],
            partialErrors: Array.isArray(pkt.partialErrors) ? pkt.partialErrors : [],
            portDiagnostics: Array.isArray(pkt.portDiagnostics) ? pkt.portDiagnostics : [],
            scannedAtIso: pkt.receivedAtIso || nowIso(),
          };
          const result = { devices, diagnostics };
          onResult(result);
          finish(() => resolve(result));
          return;
        }
      }
    });

    const unsubAck = cloudMqtt.onAck((incomingCoreKey, ack, workspaceId) => {
      if (incomingCoreKey !== coreKey) return;
      if (ownerId && workspaceId !== ownerId) return;
      if (expectedTraceId && ack.traceId !== expectedTraceId) return;
      if (!ack.ok) {
        finish(() =>
          reject(
            new AppError(
              502,
              'Tuya LAN Discovery Failed',
              ack.error || 'Core rejected Tuya LAN discovery command.',
              'tuya-discovery-failed'
            )
          )
        );
      }
    });

    dispatchCloudCommand('tuya:local:discover', { ...body, requestId }, traceparent).catch(
      (err) => {
        finish(() => reject(err));
      }
    );
  });
}
