import type { AppState, CoreNode } from '@ruangkit/contracts';

export const SUBMISSION_TIMEOUT_MS = 30_000;

export function getCorePrerequisite(
  core: CoreNode,
  state: AppState
): { message: string; showBroker: boolean } | null {
  const directReady = Boolean(core.urlSet && core.tokenSet);
  const brokerConnected = state.cloudMqtt?.status === 'connected';
  const cloudOnline = Boolean(
    core.coreKey &&
      brokerConnected &&
      (state.cloudMqtt?.connectedCoreKeys.includes(core.coreKey) ||
        core.cloudMqttStatus?.status === 'connected')
  );
  const transportReady =
    core.transportMode === 'http'
      ? directReady
      : core.transportMode === 'cloud-mqtt'
        ? cloudOnline
        : directReady || cloudOnline;

  if (!transportReady) {
    if (core.transportMode === 'cloud-mqtt') {
      return {
        message: brokerConnected
          ? `${core.name} is not online on Cloud MQTT yet. Reconnect it in Core settings.`
          : 'This Core uses Cloud MQTT. Connect the Cloud Broker to continue.',
        showBroker: true,
      };
    }
    if (!directReady && core.coreKey) {
      return {
        message: brokerConnected
          ? 'This Core has no direct connection configured. Open Core settings or reconnect via Cloud MQTT.'
          : 'This Core has no direct connection configured. Add its URL and token in Core settings, or connect the Cloud Broker for Cloud MQTT.',
        showBroker: true,
      };
    }
    return {
      message: 'Core has no direct connection configured. Add its URL and token in Core settings.',
      showBroker: false,
    };
  }

  if (core.status !== 'connected') {
    return {
      message: `${core.name} is ${core.status}. Reconnect it in Core settings before adding devices.`,
      showBroker: core.transportMode !== 'http' && !cloudOnline,
    };
  }
  return null;
}

export function isValidIPv4(value: string): boolean {
  const parts = value.split('.');
  return (
    parts.length === 4 &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  );
}

export function tuyaCloudGuard(usage: AppState['tuyaStatus']['requestUsage']): {
  blocked: boolean;
  reason: string;
} {
  if (!usage) return { blocked: false, reason: '' };
  const retryBlocked = Boolean(
    usage.retryAfterUntil &&
      Number.isFinite(Date.parse(usage.retryAfterUntil)) &&
      Date.parse(usage.retryAfterUntil) > Date.now()
  );
  const blocked = Boolean(usage.exhaustedCode || usage.budget?.exhausted || retryBlocked);
  if (!blocked) return { blocked: false, reason: '' };
  const parts = [
    usage.exhaustedCode || (usage.budget?.exhausted ? 'Daily budget exhausted' : ''),
    retryBlocked && usage.retryAfterUntil ? `retry after ${usage.retryAfterUntil}` : '',
  ].filter(Boolean);
  return { blocked: true, reason: parts.join(' · ') || 'Cloud request guard active.' };
}

