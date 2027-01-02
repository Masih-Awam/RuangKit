import {
  createTraceparent,
  type ClimateIrState,
  type TuyaCloudIrKeyListResponse,
  type TuyaCloudIrOperation,
  type TuyaCloudIrOperationListResponse,
  type TuyaCloudIrRemoteListResponse,
  type TuyaIrImportMode,
  type TuyaLocalIrCopySummary,
} from '@ruangkit/contracts';
import { ApiProblemError, parseProblemResponse } from './httpProblem.ts';

async function irJsonRequest<T>(
  token: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  body?: unknown,
  signal?: AbortSignal
): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      traceparent: createTraceparent(),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });
  if (!res.ok) {
    throw new ApiProblemError(await parseProblemResponse(res, 'Tuya IR request failed.'));
  }
  return (await res.json()) as T;
}

function cloudIrUrl(coreId: string, suffix: string): string {
  return `/api/cores/${encodeURIComponent(coreId)}/tuya/cloud/ir/${suffix}`;
}

export function listTuyaCloudIrRemotesRequest(
  token: string,
  coreId: string,
  deviceId: string,
  signal?: AbortSignal
) {
  return irJsonRequest<TuyaCloudIrRemoteListResponse>(
    token,
    'GET',
    cloudIrUrl(coreId, `remotes?deviceId=${encodeURIComponent(deviceId)}`),
    undefined,
    signal
  );
}

export function refreshTuyaCloudIrRemotesRequest(
  token: string,
  coreId: string,
  deviceId: string,
  force = false,
  signal?: AbortSignal
) {
  return irJsonRequest<TuyaCloudIrRemoteListResponse>(
    token,
    'POST',
    cloudIrUrl(coreId, 'remotes/refresh'),
    { deviceId, force },
    signal
  );
}

export function listTuyaCloudIrKeysRequest(
  token: string,
  coreId: string,
  deviceId: string,
  remoteId: string,
  signal?: AbortSignal
) {
  return irJsonRequest<TuyaCloudIrKeyListResponse>(
    token,
    'GET',
    cloudIrUrl(coreId, `remotes/${encodeURIComponent(remoteId)}/keys?deviceId=${encodeURIComponent(deviceId)}`),
    undefined,
    signal
  );
}

export function refreshTuyaCloudIrKeysRequest(
  token: string,
  coreId: string,
  deviceId: string,
  remoteId: string,
  signal?: AbortSignal
) {
  return irJsonRequest<TuyaCloudIrKeyListResponse>(
    token,
    'POST',
    cloudIrUrl(coreId, `remotes/${encodeURIComponent(remoteId)}/keys/refresh`),
    { deviceId },
    signal
  );
}

export function sendTuyaCloudIrCommandRequest(
  token: string,
  coreId: string,
  remoteId: string,
  payload: {
    deviceId: string;
    selectedKeyId?: string;
    key?: string;
    keyId?: string | number;
    standardKey?: boolean;
    acCommand?: Record<string, number>;
    requestId?: string;
  },
  signal?: AbortSignal
) {
  return irJsonRequest<{ ok: boolean; status: string; remoteId: string }>(
    token,
    'POST',
    cloudIrUrl(coreId, `remotes/${encodeURIComponent(remoteId)}/send`),
    payload,
    signal
  );
}

export function listTuyaCloudIrOperationsRequest(
  token: string,
  coreId: string,
  deviceId: string,
  signal?: AbortSignal
) {
  return irJsonRequest<TuyaCloudIrOperationListResponse>(
    token,
    'GET',
    cloudIrUrl(coreId, `operations?deviceId=${encodeURIComponent(deviceId)}`),
    undefined,
    signal
  );
}

export function startTuyaCloudIrLearnRequest(
  token: string,
  coreId: string,
  payload: {
    deviceId: string;
    remoteId?: string;
    remoteName: string;
    categoryId: number;
    keyName: string;
    climateState?: ClimateIrState;
    requestId?: string;
  },
  signal?: AbortSignal
) {
  return irJsonRequest<{ operation: TuyaCloudIrOperation | null }>(
    token,
    'POST',
    cloudIrUrl(coreId, 'learn/start'),
    payload,
    signal
  );
}

export function checkTuyaCloudIrLearnRequest(
  token: string,
  coreId: string,
  operationId: string,
  signal?: AbortSignal
) {
  return irJsonRequest<{ operation: TuyaCloudIrOperation | null }>(
    token,
    'POST',
    cloudIrUrl(coreId, 'learn/check'),
    { operationId },
    signal
  );
}

export function saveTuyaCloudIrLearnRequest(
  token: string,
  coreId: string,
  operationId: string,
  signal?: AbortSignal
) {
  return irJsonRequest<{ operation: TuyaCloudIrOperation | null; remoteId: string }>(
    token,
    'POST',
    cloudIrUrl(coreId, 'learn/save'),
    { operationId },
    signal
  );
}

export function cancelTuyaCloudIrOperationRequest(
  token: string,
  coreId: string,
  operationId: string,
  signal?: AbortSignal
) {
  return irJsonRequest<{ operation: TuyaCloudIrOperation | null }>(
    token,
    'DELETE',
    cloudIrUrl(coreId, `operations/${encodeURIComponent(operationId)}`),
    undefined,
    signal
  );
}

export function remediateTuyaCloudIrOperationRequest(
  token: string,
  coreId: string,
  operationId: string,
  signal?: AbortSignal
) {
  return irJsonRequest<{ operation: TuyaCloudIrOperation | null }>(
    token,
    'POST',
    cloudIrUrl(coreId, `operations/${encodeURIComponent(operationId)}/remediate`),
    {},
    signal
  );
}

export function previewCopyTuyaIrLibraryRequest(
  token: string,
  payload: {
    sourceCoreId: string;
    targetCoreId: string;
    sourceDeviceId: string;
    targetDeviceId: string;
    remotes?: string[];
    mode?: TuyaIrImportMode;
  },
  signal?: AbortSignal
) {
  return irJsonRequest<TuyaLocalIrCopySummary>(
    token,
    'POST',
    '/api/tuya/ir/copy/preview',
    payload,
    signal
  );
}

export function copyTuyaIrLibraryRequest(
  token: string,
  payload: {
    sourceCoreId: string;
    targetCoreId: string;
    sourceDeviceId: string;
    targetDeviceId: string;
    remotes?: string[];
    mode?: TuyaIrImportMode;
  },
  signal?: AbortSignal
) {
  return irJsonRequest<TuyaLocalIrCopySummary>(
    token,
    'POST',
    '/api/tuya/ir/copy',
    payload,
    signal
  );
}
