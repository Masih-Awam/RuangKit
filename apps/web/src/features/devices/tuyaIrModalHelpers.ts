import { TUYA_IR_PROFILE_WIFI_SYSTEM } from '@ruangkit/contracts';
import { ApiProblemError } from '../../shared/infrastructure/authClient.ts';

export interface TuyaIrDeviceRef {
  id: string;
  name: string;
  coreId?: string;
  tuyaMode?: 'local' | 'cloud';
  irProfile?: string;
  online?: boolean;
}

export function formatIrErrorText(err: unknown): string {
  if (err instanceof ApiProblemError) {
    const code = err.problem.errorCode
      ? ` [${err.problem.errorCode}${err.problem.stage ? `/${err.problem.stage}` : ''}]`
      : '';
    return `${err.problem.title}: ${err.problem.detail}${code}${err.problem.traceId ? ` (trace ${err.problem.traceId})` : ''}`;
  }
  return err instanceof Error ? err.message : 'Tuya IR request failed';
}

export function makeIrRequestId(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now()}${Math.floor(Math.random() * 1_000_000)}`;
  return `${prefix}_${random}`.slice(0, 120);
}

export function isCanonicalIrDeviceId(value: string | undefined): value is string {
  return typeof value === 'string' && /^d_[A-Za-z0-9_-]+$/.test(value);
}

export function isValidIrTarget(device: TuyaIrDeviceRef, coreId: string): boolean {
  return (
    isCanonicalIrDeviceId(device.id) &&
    Boolean(coreId) &&
    device.tuyaMode === 'local' &&
    device.irProfile === TUYA_IR_PROFILE_WIFI_SYSTEM
  );
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + chunk)));
  }
  return btoa(binary);
}
