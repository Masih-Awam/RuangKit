import fs from 'node:fs';
import path from 'node:path';

const STRICT_TRYCLOUDFLARE_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com$/;

export function parseTryCloudflareHostname(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let candidate = trimmed;
  if (!candidate.includes('://')) {
    candidate = `https://${candidate}`;
  }
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.port) return null;
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) return null;
  const host = parsed.hostname.toLowerCase();
  if (!STRICT_TRYCLOUDFLARE_HOST.test(host)) return null;
  return {
    hostname: host,
    origin: `https://${host}`,
  };
}

export function buildDevOriginEnv({
  tunnelOrigin,
  tunnelHostname,
  existingAllowedOrigins = '',
  existingViteAllowedHosts = 'localhost,127.0.0.1,[::1],app',
}) {
  const originSet = new Set(
    existingAllowedOrigins
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && !s.endsWith('.trycloudflare.com') && !s.includes('ruangkit.example.com'))
  );
  if (tunnelOrigin) {
    originSet.add(tunnelOrigin);
  }

  const hostSet = new Set(
    existingViteAllowedHosts
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && !s.endsWith('.trycloudflare.com'))
  );
  for (const base of ['localhost', '127.0.0.1', '[::1]', 'app']) {
    hostSet.add(base);
  }
  if (tunnelHostname) {
    hostSet.add(tunnelHostname);
  }

  return {
    PUBLIC_BASE_URL: tunnelOrigin || '',
    ALLOWED_ORIGINS: [...originSet].join(','),
    VITE_ALLOWED_HOSTS: [...hostSet].join(','),
  };
}

export function writeTunnelStateAtomic(filePath, state) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o644 });
  fs.renameSync(tmp, filePath);
}

export function removeTunnelState(filePath) {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // ignore
  }
}

export function parseSynchronizedTunnelState(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.synchronized !== true) return null;
    const valid = parseTryCloudflareHostname(parsed?.origin || parsed?.hostname);
    if (!valid) return null;
    return {
      origin: valid.origin,
      hostname: valid.hostname,
      generation: String(parsed.generation || ''),
      synchronized: true,
      updatedAt: String(parsed.updatedAt || ''),
    };
  } catch {
    return null;
  }
}

export function readTunnelState(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return parseSynchronizedTunnelState(raw);
  } catch {
    return null;
  }
}
