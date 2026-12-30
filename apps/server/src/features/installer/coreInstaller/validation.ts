import path from 'node:path';

export const SAFE_HOST_RE = /^(?:[a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])(?::[0-9]{1,5})?$/;
export const SAFE_BINARY_NAME_RE = /^ruangkit-core-(?:(linux|darwin)-(amd64|arm64)|(windows)-(amd64|arm64)\.exe)$/;
export const SAFE_DEB_NAME_RE = /^ruangkit-core_[0-9]+\.[0-9]+\.[0-9]+_(amd64|arm64)\.deb$/;
export const SAFE_MQTT_URL_RE = /^[a-zA-Z0-9:/.?&=%_-]+$/;

export function parseCargoPackageVersion(cargoText: string): string | null {
  const lines = cargoText.split(/\r?\n/);
  const packageIndex = lines.findIndex((line) => line.trim() === '[package]');
  if (packageIndex < 0) return null;
  for (let index = packageIndex + 1; index < lines.length; index++) {
    const line = lines[index].trim();
    if (line.startsWith('[')) break;
    const match = /^version\s*=\s*"([0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?)"\s*(?:#.*)?$/.exec(line);
    if (match?.[1]) return match[1];
  }
  return null;
}

export const EXCLUDED_DIR_NAMES = new Set(['dist', 'bin', '.git', 'node_modules', 'data', 'target', '.idea', '.vscode', 'test', 'tests']);


export function sanitizeOrigin(params: {
  forwardedProto?: string | string[];
  protocol?: string;
  forwardedHost?: string | string[];
  host?: string | string[];
  fallbackPort?: number;
}): string {
  const pickFirst = (val?: string | string[]): string => {
    const raw = Array.isArray(val) ? val[0] : val;
    if (!raw) return '';
    return raw.split(',')[0].trim();
  };

  const protoRaw = (pickFirst(params.forwardedProto) || params.protocol || 'http').toLowerCase();
  const proto = protoRaw === 'https' ? 'https' : 'http';

  const hostRaw = pickFirst(params.forwardedHost) || pickFirst(params.host);
  if (hostRaw && hostRaw.length <= 255 && SAFE_HOST_RE.test(hostRaw) && !hostRaw.includes('..')) {
    return `${proto}://${hostRaw}`;
  }
  const port = params.fallbackPort && Number.isFinite(params.fallbackPort) ? params.fallbackPort : 3000;
  return `http://127.0.0.1:${port}`;
}

export function sanitizePublicMqttUrl(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed || trimmed.length > 256 || !SAFE_MQTT_URL_RE.test(trimmed)) return '';
  try {
    const u = new URL(trimmed);
    if (!['mqtt:', 'mqtts:', 'ws:', 'wss:'].includes(u.protocol)) return '';
    // Never embed broker credentials into generated installer scripts
    if (u.username || u.password) return '';
    return trimmed;
  } catch {
    return '';
  }
}

export const ALLOWED_BUNDLE_FILE_NAMES = new Set([
  '.env.example',
  'cargo.lock',
  'cargo.toml',
  'cargo.toml.orig',
  'docker-compose.usb.yml',
  'docker-compose.yml',
  'dockerfile',
  'license',
  'license.md',
  'makefile',
  'mosquitto.conf',
  'notice',
  'readme',
  'readme.md',
  'version',
]);

export const ALLOWED_BUNDLE_EXTENSIONS = new Set([
  '.md',
  '.ps1',
  '.rs',
  '.sh',
]);

export function isAllowedCoreBundleFile(name: string): boolean {
  const baseName = path.basename(name).toLowerCase();
  const extension = path.extname(baseName);
  if (
    baseName === '.env' ||
    (baseName.startsWith('.env.') && baseName !== '.env.example') ||
    (extension !== '.rs' && /(?:^|[._-])(service[-_]?account|credentials|secret)(?:[._-]|$)/.test(baseName))
  ) {
    return false;
  }
  if (
    ['.bak', '.crt', '.db', '.db-shm', '.db-wal', '.jks', '.key', '.log', '.p12', '.pem', '.pfx', '.sqlite', '.sqlite3'].includes(extension)
  ) {
    return false;
  }
  return ALLOWED_BUNDLE_FILE_NAMES.has(baseName) || ALLOWED_BUNDLE_EXTENSIONS.has(extension);
}

export function normalizeAssetBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed.length > 2048 || !/^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~-]+)*$/i.test(trimmed)) {
    throw new Error('Invalid asset base URL. Expected a safe HTTPS URL without credentials, query, or fragment.');
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== 'https:' ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      throw new Error('Invalid asset base URL. Expected a safe HTTPS URL without credentials, query, or fragment.');
    }
  } catch {
    throw new Error('Invalid asset base URL. Expected a safe HTTPS URL without credentials, query, or fragment.');
  }
  return trimmed;
}

