import 'dotenv/config';
import net from 'node:net';
import { lookup } from 'node:dns/promises';
import { Agent } from 'undici';

export interface ServerEnvConfig {
  port: number;
  cloudMqttUrl: string;
  cloudMqttUsername: string;
  cloudMqttPassword: string;
  bootstrapAdminName: string;
  bootstrapAdminEmail: string;
  bootstrapAdminPassword: string;
  publicBaseUrl: string;
  allowedOrigins: string[];
  allowPublicRegistration: boolean;
  trustedProxy: false | string | string[];
}

function parseTrustedProxy(raw: string | undefined): false | string | string[] {
  const clean = raw?.trim();
  if (!clean || clean.toLowerCase() === 'false') return false;
  if (clean.toLowerCase() === 'true' || clean === '*') {
    throw new Error('TRUSTED_PROXY must name specific proxy IPs/CIDRs or "loopback", not true/*.');
  }
  const parts = clean.split(',').map((p) => p.trim()).filter(Boolean);
  return parts.length === 1 ? parts[0] : parts;
}

export function loadServerEnv(): ServerEnvConfig {
  return {
    port: Number(process.env.PORT) || 3000,
    cloudMqttUrl: process.env.CLOUD_MQTT_URL?.trim() || '',
    cloudMqttUsername: process.env.CLOUD_MQTT_USER?.trim() || '',
    cloudMqttPassword: process.env.CLOUD_MQTT_PASS || '',
    bootstrapAdminName: process.env.BOOTSTRAP_ADMIN_NAME?.trim() || 'RuangKit Administrator',
    bootstrapAdminEmail: process.env.BOOTSTRAP_ADMIN_EMAIL?.trim() || '',
    bootstrapAdminPassword: process.env.BOOTSTRAP_ADMIN_PASSWORD || '',
    publicBaseUrl: process.env.PUBLIC_BASE_URL?.trim() || '',
    allowedOrigins: (process.env.ALLOWED_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean),
    allowPublicRegistration: process.env.ALLOW_PUBLIC_REGISTRATION?.trim().toLowerCase() !== 'false',
    trustedProxy: parseTrustedProxy(process.env.TRUSTED_PROXY),
  };
}

export function isValidCoreKey(raw: string): boolean {
  return /^[a-zA-Z0-9_-]{3,48}$/.test(raw.trim());
}

export function isPrivateOrLoopbackIp(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (clean === 'localhost' || clean.endsWith('.local')) return true;
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && parts[2] === 0) ||
      (a === 192 && b === 0 && parts[2] === 2) ||
      (a === 192 && b === 88 && parts[2] === 99) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && parts[2] === 100) ||
      (a === 203 && b === 0 && parts[2] === 113)
    ) return true;
  }
  if (net.isIPv6(clean)) {
    if (clean.startsWith('::ffff:')) {
      const mapped = clean.slice('::ffff:'.length);
      if (net.isIPv4(mapped)) return isPrivateOrLoopbackIp(mapped);
      const hex = mapped.split(':').filter(Boolean);
      if (hex.length === 1 && /^[0-9a-f]{1,8}$/.test(hex[0])) {
        const value = Number.parseInt(hex[0], 16) >>> 0;
        return isPrivateOrLoopbackIp(`${value >>> 24}.${(value >>> 16) & 255}.${(value >>> 8) & 255}.${value & 255}`);
      }
      if (hex.length === 2 && hex.every((part) => /^[0-9a-f]{1,4}$/.test(part))) {
        const high = Number.parseInt(hex[0], 16);
        const low = Number.parseInt(hex[1], 16);
        return isPrivateOrLoopbackIp(`${high >>> 8}.${high & 255}.${low >>> 8}.${low & 255}`);
      }
      return true;
    }
    if (
      clean === '::' || clean === '::1' || clean === '0:0:0:0:0:0:0:0' || clean === '0:0:0:0:0:0:0:1' || clean.startsWith('fc') || clean.startsWith('fd') ||
      /^fe[89ab][0-9a-f]:/.test(clean) || clean.startsWith('ff')
    ) {
      return true;
    }
  }
  return false;
}

export async function validateResolvedPublicHost(
  host: string,
  resolve: (hostname: string) => Promise<Array<{ address: string }>> = async (hostname) => lookup(hostname, { all: true, verbatim: true })
): Promise<void> {
  await resolvePublicAddresses(host, resolve);
}

export async function resolvePublicAddresses(
  host: string,
  resolve: (hostname: string) => Promise<Array<{ address: string; family?: number }>> = async (hostname) => lookup(hostname, { all: true, verbatim: true })
): Promise<Array<{ address: string; family: number }>> {
  const normalized = host.replace(/^\[|\]$/g, '');
  if (isPrivateOrLoopbackIp(normalized)) throw new Error('Private or loopback hosts are blocked.');
  const literalFamily = net.isIP(normalized);
  const addresses = literalFamily ? [{ address: normalized, family: literalFamily }] : await resolve(normalized);
  if (addresses.length === 0 || addresses.some((address) => isPrivateOrLoopbackIp(address.address))) {
    throw new Error('Host resolves to a private, reserved, or loopback address.');
  }
  return addresses.map((address) => ({ address: address.address, family: address.family || net.isIP(address.address) }));
}

export async function createPinnedPublicDispatcher(
  host: string,
  resolve: (hostname: string) => Promise<Array<{ address: string; family: number }>> = async (hostname) => lookup(hostname, { all: true, verbatim: true })
): Promise<Agent> {
  const addresses = await resolvePublicAddresses(host, resolve);
  const pinned = addresses[0];
  return new Agent({
    connect: {
      lookup: (_hostname, options, callback) => {
        if (options && typeof options === 'object' && 'all' in options && options.all) {
          (callback as (err: NodeJS.ErrnoException | null, addresses: Array<{ address: string; family: number }>) => void)(
            null,
            [{ address: pinned.address, family: pinned.family }]
          );
          return;
        }
        callback(null, pinned.address, pinned.family);
      },
    },
  });
}

export function validateBrokerUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; reason: string } {
  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) {
    return { ok: false, reason: 'MQTT broker URL exceeds 2048 characters.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'Invalid MQTT broker URL syntax.' };
  }

  if (!['mqtts:', 'wss:'].includes(parsed.protocol)) {
    return { ok: false, reason: 'Cloud MQTT requires TLS via mqtts: or wss:.' };
  }

  if (!parsed.hostname || isPrivateOrLoopbackIp(parsed.hostname)) {
    return { ok: false, reason: 'Private or loopback broker hosts are blocked.' };
  }

  return { ok: true, url: parsed };
}

/**
 * Validates a remote RuangKitCore domain URL exposed to the Cloud app.
 * Blocks private/loopback/metadata IPs (SSRF) and embedded credentials.
 */
export function validateCoreUrl(
  rawUrl: string,
  options: { allowLoopbackForTest?: boolean } = {}
):
  | { ok: true; httpUrl: string; originDisplay: string }
  | { ok: false; reason: string } {
  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) {
    return { ok: false, reason: 'RuangKitCore URL exceeds 2048 characters.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'Invalid RuangKitCore URL.' };
  }

  if (!['https:', 'http:'].includes(parsed.protocol)) {
    return { ok: false, reason: 'Use https:// or http:// URL.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Embedded URL credentials are not allowed.' };
  }

  if (!parsed.hostname) {
    return { ok: false, reason: 'Core hostname required.' };
  }

  if (!options.allowLoopbackForTest && isPrivateOrLoopbackIp(parsed.hostname)) {
    return { ok: false, reason: 'Private or loopback Core URLs are blocked. Expose Core to a domain.' };
  }

  const basePath = parsed.pathname.replace(/\/+$/, '');
  const httpUrl = `${parsed.protocol}//${parsed.host}${basePath}`;
  const originDisplay = `${parsed.protocol}//${parsed.host}`;

  return { ok: true, httpUrl, originDisplay };
}

/**
 * Validates a Tuya Local LAN device IP address (TCP port 6668) before forwarding to Core.
 */
export function validateTuyaLocalIp(rawIp: string): { ok: true; ip: string } | { ok: false; reason: string } {
  const ip = rawIp.trim();
  if (!net.isIPv4(ip)) {
    return { ok: false, reason: 'Valid IPv4 address required (e.g. 192.168.1.50).' };
  }
  const parts = ip.split('.').map(Number);
  if (parts[0] === 127 || parts[0] === 0) {
    return { ok: false, reason: 'Loopback address not permitted.' };
  }
  if (parts[0] === 169 && parts[1] === 254) {
    return { ok: false, reason: 'Link-local metadata address not permitted.' };
  }
  return { ok: true, ip };
}
