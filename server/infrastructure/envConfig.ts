import 'dotenv/config';
import net from 'node:net';
import path from 'node:path';

export interface ServerEnvConfig {
  port: number;
  dbPath: string;
  cloudMqttUrl: string;
  cloudMqttUsername: string;
  cloudMqttPassword: string;
  bootstrapAdminName: string;
  bootstrapAdminEmail: string;
  bootstrapAdminPassword: string;
}

export function resolveSafeDbPath(rawPath?: string): string {
  const cwd = path.resolve(process.cwd());
  const candidate = rawPath?.trim() || path.join('data', 'ruangkit.db');
  if (candidate === ':memory:') return ':memory:';
  const resolved = path.resolve(cwd, candidate);
  if (!resolved.startsWith(cwd + path.sep)) {
    return path.resolve(cwd, 'data', 'ruangkit.db');
  }
  return resolved;
}

export function loadServerEnv(): ServerEnvConfig {
  return {
    port: Number(process.env.PORT) || 3000,
    dbPath: resolveSafeDbPath(process.env.RUANGKIT_DB_PATH),
    cloudMqttUrl: process.env.CLOUD_MQTT_URL?.trim() || '',
    cloudMqttUsername: process.env.CLOUD_MQTT_USER?.trim() || '',
    cloudMqttPassword: process.env.CLOUD_MQTT_PASS || '',
    bootstrapAdminName: process.env.BOOTSTRAP_ADMIN_NAME?.trim() || 'RuangKit Administrator',
    bootstrapAdminEmail: process.env.BOOTSTRAP_ADMIN_EMAIL?.trim() || '',
    bootstrapAdminPassword: process.env.BOOTSTRAP_ADMIN_PASSWORD || '',
  };
}

export function isValidCoreKey(raw: string): boolean {
  return /^[a-zA-Z0-9_-]{3,48}$/.test(raw.trim());
}

function isPrivateOrLoopbackIp(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (clean === 'localhost' || clean.endsWith('.local')) return true;
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  }
  if (net.isIPv6(clean)) {
    if (clean === '::1' || clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

export function validateBrokerUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'Invalid MQTT broker URL syntax.' };
  }

  if (!['mqtt:', 'mqtts:', 'ws:', 'wss:'].includes(parsed.protocol)) {
    return { ok: false, reason: 'Protocol must be mqtts:, mqtt:, wss:, or ws:.' };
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
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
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
