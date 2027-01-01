import type {
  AppState,
  TuyaDiscoveredLanDevice,
  TuyaDiscoveryDiagnostics,
  TuyaLocalVersion,
} from '@ruangkit/contracts';
import type { CloudTelemetryBatchItem } from '../../domain/ports.ts';

function normalizeDiscoveredVersion(version: string | undefined): TuyaLocalVersion {
  if (version === '3.1' || version === '3.3' || version === '3.4' || version === '3.5') {
    return version;
  }
  return '3.3';
}

function candidateKey(device: TuyaDiscoveredLanDevice): string {
  return device.id || `tcp:${device.ip}`;
}

export function applyTuyaDiscoveryTelemetry(
  state: AppState,
  coreId: string,
  pkt: CloudTelemetryBatchItem,
  receivedAtIso: string
): AppState | null {
  const targetCore = state.cores.find((core) => core.id === coreId);
  const completedIds = targetCore?.tuyaStatus.discoveryDiagnostics?.completedRequestIds;

  if (pkt.kind === 'tuya_local_discovery' && pkt.device) {
    if (!pkt.requestId || completedIds?.includes(pkt.requestId)) {
      return null; // Reject untagged legacy packets and late telemetry for completed scans.
    }
    const raw = pkt.device;
    const isTcpOnly =
      raw.id === '' &&
      raw.identityConfidence === 'open_port_only_unverified' &&
      typeof raw.ip === 'string' &&
      raw.ip.length > 0;
    const hasValidId = typeof raw.id === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(raw.id);
    if ((!hasValidId && !isTcpOnly) || typeof raw.ip !== 'string') {
      return null;
    }
    const device: TuyaDiscoveredLanDevice = {
      ...raw,
      version: normalizeDiscoveredVersion(raw.version),
    };
    const key = candidateKey(device);
    const updateList = (list: TuyaDiscoveredLanDevice[]) =>
      [...list.filter((item) => candidateKey(item) !== key), device].slice(-256);
    const updateActive = !state.activeCoreId || state.activeCoreId === coreId;
    return {
      ...state,
      cores: state.cores.map((core) =>
        core.id === coreId
          ? {
              ...core,
              tuyaStatus: {
                ...core.tuyaStatus,
                discoveredLan: updateList(core.tuyaStatus.discoveredLan),
              },
            }
          : core
      ),
      tuyaStatus: updateActive
        ? {
            ...state.tuyaStatus,
            discoveredLan: updateList(state.tuyaStatus.discoveredLan),
          }
        : state.tuyaStatus,
    };
  }

  if (pkt.kind === 'tuya_local_discovery_complete') {
    if (!pkt.requestId) return null;
    const priorIds = completedIds ?? [];
    const nextIds = pkt.requestId
      ? [...priorIds.filter((id) => id !== pkt.requestId), pkt.requestId].slice(-16)
      : priorIds;
    const diagnostics: TuyaDiscoveryDiagnostics = {
      subnets: Array.isArray(pkt.subnets) ? pkt.subnets : [],
      partialErrors: Array.isArray(pkt.partialErrors) ? pkt.partialErrors : [],
      portDiagnostics: Array.isArray(pkt.portDiagnostics) ? pkt.portDiagnostics : [],
      scannedAtIso: receivedAtIso,
      completedRequestIds: nextIds,
    };
    const updateActive = !state.activeCoreId || state.activeCoreId === coreId;
    return {
      ...state,
      cores: state.cores.map((core) =>
        core.id === coreId
          ? { ...core, tuyaStatus: { ...core.tuyaStatus, discoveryDiagnostics: diagnostics } }
          : core
      ),
      tuyaStatus: updateActive
        ? { ...state.tuyaStatus, discoveryDiagnostics: diagnostics }
        : state.tuyaStatus,
    };
  }

  return null;
}
