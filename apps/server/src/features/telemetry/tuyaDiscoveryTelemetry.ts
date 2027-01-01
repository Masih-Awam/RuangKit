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

export function applyTuyaDiscoveryTelemetry(
  state: AppState,
  coreId: string,
  pkt: CloudTelemetryBatchItem,
  receivedAtIso: string
): AppState | null {
  if (pkt.kind === 'tuya_local_discovery' && pkt.device) {
    const raw = pkt.device;
    if (
      typeof raw.id !== 'string' ||
      !/^[A-Za-z0-9_-]{4,64}$/.test(raw.id) ||
      typeof raw.ip !== 'string'
    ) {
      return null;
    }
    const device: TuyaDiscoveredLanDevice = {
      ...raw,
      version: normalizeDiscoveredVersion(raw.version),
    };
    const updateList = (list: TuyaDiscoveredLanDevice[]) =>
      [...list.filter((item) => item.id !== device.id), device].slice(-256);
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
    const diagnostics: TuyaDiscoveryDiagnostics = {
      subnets: Array.isArray(pkt.subnets) ? pkt.subnets : [],
      partialErrors: Array.isArray(pkt.partialErrors) ? pkt.partialErrors : [],
      portDiagnostics: Array.isArray(pkt.portDiagnostics) ? pkt.portDiagnostics : [],
      scannedAtIso: receivedAtIso,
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
