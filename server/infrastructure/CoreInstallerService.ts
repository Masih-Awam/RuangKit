import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface CoreBinaryTarget {
  os: 'linux' | 'darwin' | 'windows';
  arch: 'amd64' | 'arm64';
  filename: string;
  available: boolean;
  url: string;
  sizeBytes?: number;
  sha256?: string;
}

export interface CoreInstallerPackage {
  id: string;
  os: 'linux' | 'darwin' | 'windows';
  arch: 'amd64' | 'arm64';
  label: string;
  format: 'exe' | 'app' | 'deb' | 'setup';
  filename: string;
  available: boolean;
  primary: boolean;
  url: string;
  sizeBytes?: number;
}

export interface CoreInstallerManifest {
  version: string;
  releasedAt: string;
  cloudBaseUrl: string;
  cloudMqttUrl: string;
  assetBaseUrl?: string;
  prebuiltAvailableCount: number;
  scripts: {
    unix: string;
    windows: string;
  };
  commands: {
    unix: string;
    windows: string;
  };
  bundleTarGzUrl: string;
  bundleZipUrl: string;
  packages: CoreInstallerPackage[];
  binaries: CoreBinaryTarget[];
}

const BINARY_TARGETS: ReadonlyArray<{
  os: 'linux' | 'darwin' | 'windows';
  arch: 'amd64' | 'arm64';
  filename: string;
}> = [
  { os: 'linux', arch: 'amd64', filename: 'ruangkit-core-linux-amd64' },
  { os: 'linux', arch: 'arm64', filename: 'ruangkit-core-linux-arm64' },
  { os: 'darwin', arch: 'arm64', filename: 'ruangkit-core-darwin-arm64' },
  { os: 'darwin', arch: 'amd64', filename: 'ruangkit-core-darwin-amd64' },
  { os: 'windows', arch: 'amd64', filename: 'ruangkit-core-windows-amd64.exe' },
  { os: 'windows', arch: 'arm64', filename: 'ruangkit-core-windows-arm64.exe' },
];

type PackageDef = {
  id: string;
  os: 'linux' | 'darwin' | 'windows';
  arch: 'amd64' | 'arm64';
  label: string;
  format: 'exe' | 'app' | 'deb' | 'setup';
  primary: boolean;
  sourceBinary: string;
  debArch?: 'amd64' | 'arm64';
};

const PACKAGE_DEFS: ReadonlyArray<PackageDef> = [
  {
    id: 'windows-amd64-exe',
    os: 'windows',
    arch: 'amd64',
    label: 'Windows Setup (.exe · 64-bit)',
    format: 'exe',
    primary: true,
    sourceBinary: 'ruangkit-core-windows-amd64.exe',
  },
  {
    id: 'windows-arm64-exe',
    os: 'windows',
    arch: 'arm64',
    label: 'ARM64 (.exe)',
    format: 'exe',
    primary: false,
    sourceBinary: 'ruangkit-core-windows-arm64.exe',
  },
  {
    id: 'macos-arm64-app',
    os: 'darwin',
    arch: 'arm64',
    label: 'macOS Installer (.app · Apple Silicon)',
    format: 'app',
    primary: true,
    sourceBinary: 'ruangkit-core-darwin-arm64',
  },
  {
    id: 'macos-amd64-app',
    os: 'darwin',
    arch: 'amd64',
    label: 'Intel (.app)',
    format: 'app',
    primary: false,
    sourceBinary: 'ruangkit-core-darwin-amd64',
  },
  {
    id: 'linux-amd64-deb',
    os: 'linux',
    arch: 'amd64',
    label: 'Ubuntu / Debian (.deb · x64)',
    format: 'deb',
    primary: true,
    sourceBinary: 'ruangkit-core-linux-amd64',
    debArch: 'amd64',
  },
  {
    id: 'linux-arm64-deb',
    os: 'linux',
    arch: 'arm64',
    label: 'Raspberry Pi / ARM64 (.deb)',
    format: 'deb',
    primary: false,
    sourceBinary: 'ruangkit-core-linux-arm64',
    debArch: 'arm64',
  },
  {
    id: 'linux-amd64-setup',
    os: 'linux',
    arch: 'amd64',
    label: 'Universal Setup (x64)',
    format: 'setup',
    primary: false,
    sourceBinary: 'ruangkit-core-linux-amd64',
  },
  {
    id: 'linux-arm64-setup',
    os: 'linux',
    arch: 'arm64',
    label: 'Universal Setup (ARM64)',
    format: 'setup',
    primary: false,
    sourceBinary: 'ruangkit-core-linux-arm64',
  },
];

const SAFE_HOST_RE = /^(?:[a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])(?::[0-9]{1,5})?$/;
const SAFE_BINARY_NAME_RE = /^ruangkit-core-(?:(linux|darwin)-(amd64|arm64)|(windows)-(amd64|arm64)\.exe)$/;
const SAFE_DEB_NAME_RE = /^ruangkit-core_[0-9]+\.[0-9]+\.[0-9]+_(amd64|arm64)\.deb$/;
const SAFE_MQTT_URL_RE = /^[a-zA-Z0-9:/.?&=%_-]+$/;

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

const EXCLUDED_DIR_NAMES = new Set(['dist', 'bin', '.git', 'node_modules', 'data', 'target', '.idea', '.vscode']);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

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

const ALLOWED_BUNDLE_FILE_NAMES = new Set([
  '.env.example',
  'cargo.lock',
  'cargo.toml',
  'cargo.toml.orig',
  'docker-compose.lan.yml',
  'docker-compose.usb.yml',
  'docker-compose.yml',
  'dockerfile',
  'go.mod',
  'go.sum',
  'license',
  'license.md',
  'makefile',
  'mosquitto.conf',
  'notice',
  'readme',
  'readme.md',
  'version',
]);

const ALLOWED_BUNDLE_EXTENSIONS = new Set([
  '.go',
  '.md',
  '.ps1',
  '.rs',
  '.sh',
]);

function isAllowedCoreBundleFile(name: string): boolean {
  const baseName = path.basename(name).toLowerCase();
  if (
    baseName === '.env' ||
    (baseName.startsWith('.env.') && baseName !== '.env.example') ||
    /(?:^|[._-])(service[-_]?account|credentials|secret)(?:[._-]|$)/.test(baseName)
  ) {
    return false;
  }
  const extension = path.extname(baseName);
  if (
    ['.bak', '.crt', '.db', '.db-shm', '.db-wal', '.jks', '.key', '.log', '.p12', '.pem', '.pfx', '.sqlite', '.sqlite3'].includes(extension)
  ) {
    return false;
  }
  return ALLOWED_BUNDLE_FILE_NAMES.has(baseName) || ALLOWED_BUNDLE_EXTENSIONS.has(extension);
}

function normalizeAssetBaseUrl(raw: string): string {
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

function isPathWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function buildMacAppLauncher(): string {
  return `#!/bin/sh
set -eu
DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
RES="$(CDPATH= cd -- "$DIR/../Resources" && pwd)"
BIN="$RES/ruangkit-core"
CFG="$RES/installer-config.json"
chmod +x "$BIN" 2>/dev/null || true
osascript -e 'on run argv
set binPath to item 1 of argv
set configPath to item 2 of argv
set quotedBinPath to quoted form of binPath
set quotedConfigPath to quoted form of configPath
set shellCommand to quotedBinPath & " install --config " & quotedConfigPath
tell application "Terminal" to do script shellCommand
tell application "Terminal" to activate
end run' "$BIN" "$CFG"
`;
}

interface ArchiveEntry {
  relPath: string;
  content: Buffer;
  mode: number;
  mtimeSec: number;
}

function createTar(entries: ArchiveEntry[]): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    const fullName = entry.relPath.replace(/\\/g, '/');
    let nameField = fullName;
    let prefixField = '';
    if (Buffer.byteLength(fullName, 'utf8') > 100) {
      const idx = fullName.lastIndexOf('/');
      if (idx > 0 && idx <= 155 && fullName.length - idx - 1 <= 100) {
        prefixField = fullName.slice(0, idx);
        nameField = fullName.slice(idx + 1);
      }
    }

    const header = Buffer.alloc(512, 0);
    header.write(nameField, 0, Math.min(100, Buffer.byteLength(nameField)), 'utf8');
    header.write(`${entry.mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${entry.content.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write(`${Math.max(0, entry.mtimeSec).toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    if (prefixField) {
      header.write(prefixField, 345, Math.min(155, Buffer.byteLength(prefixField)), 'utf8');
    }

    let chksum = 0;
    for (let i = 0; i < 512; i++) chksum += header[i];
    header.write(`${chksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');

    chunks.push(header);
    chunks.push(entry.content);
    const rem = entry.content.length % 512;
    if (rem !== 0) {
      chunks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(chunks);
}

function createTarGz(entries: ArchiveEntry[]): Buffer { return zlib.gzipSync(createTar(entries), { level: 6 }); }
function* bufferChunks(content: Buffer, chunkSize = 64 * 1024): Iterable<Buffer> {
  for (let offset = 0; offset < content.length; offset += chunkSize) {
    yield content.subarray(offset, Math.min(offset + chunkSize, content.length));
  }
}

async function compressStream(source: Iterable<Buffer>, compressor: Transform): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  await pipeline(Readable.from(source), compressor, sink);
  return Buffer.concat(chunks);
}

function* createTarChunks(entries: ArchiveEntry[]): Iterable<Buffer> {
  for (const entry of entries) {
    const fullName = entry.relPath.replace(/\\/g, '/');
    let nameField = fullName;
    let prefixField = '';
    if (Buffer.byteLength(fullName, 'utf8') > 100) {
      const idx = fullName.lastIndexOf('/');
      if (idx > 0 && idx <= 155 && fullName.length - idx - 1 <= 100) {
        prefixField = fullName.slice(0, idx);
        nameField = fullName.slice(idx + 1);
      }
    }
    const header = Buffer.alloc(512, 0);
    header.write(nameField, 0, Math.min(100, Buffer.byteLength(nameField)), 'utf8');
    header.write(`${entry.mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${entry.content.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write(`${Math.max(0, entry.mtimeSec).toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    if (prefixField) header.write(prefixField, 345, Math.min(155, Buffer.byteLength(prefixField)), 'utf8');
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += header[i];
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
    yield header;
    yield* bufferChunks(entry.content);
    const remainder = entry.content.length % 512;
    if (remainder !== 0) yield Buffer.alloc(512 - remainder, 0);
  }
  yield Buffer.alloc(1024, 0);
}

async function createTarGzAsync(entries: ArchiveEntry[]): Promise<Buffer> {
  return compressStream(createTarChunks(entries), zlib.createGzip({ level: 6 }));
}

function createZip(entries: ArchiveEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.relPath.replace(/\\/g, '/'), 'utf8');
    const compressed = zlib.deflateRawSync(entry.content, { level: 6 });
    const checksum = crc32(entry.content);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x5421, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    localParts.push(local, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x5421, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(((0o100000 | (entry.mode & 0o777)) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

async function createZipAsync(entries: ArchiveEntry[]): Promise<Buffer> {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.relPath.replace(/\\/g, '/'), 'utf8');
    const compressed = await compressStream(bufferChunks(entry.content), zlib.createDeflateRaw({ level: 6 }));
    const checksum = crc32(entry.content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8); local.writeUInt16LE(0, 10); local.writeUInt16LE(0x5421, 12);
    local.writeUInt32LE(checksum, 14); local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.content.length, 22); local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(0x0314, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(8, 10); central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x5421, 14); central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(entry.content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(((0o100000 | (entry.mode & 0o777)) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

export type ClickablePackageResult =
  | { kind: 'file'; filePath: string; filename: string; contentType: string }
  | { kind: 'buffer'; buffer: Buffer; filename: string; contentType: string };

export class CoreInstallerService {
  private readonly coreDir: string;
  private readonly distDir: string;
  private readonly installerDir: string;
  private readonly releasedAt: string;
  private readonly publicAssetBaseUrl: string;
  private readonly hashCache = new Map<string, { mtimeMs: number; size: number; sha256: string }>();
  private readonly bundleCache = new Map<string, { signature: string; result: { filename: string; contentType: string; buffer: Buffer } }>();
  private readonly packageCache = new Map<string, { signature: string; result: ClickablePackageResult }>();
  private readonly bundleBuilds = new Map<string, Promise<{ filename: string; contentType: string; buffer: Buffer }>>();
  private readonly packageBuilds = new Map<string, Promise<ClickablePackageResult | null>>();

  constructor(workspaceRoot: string, options: { publicAssetBaseUrl?: string } = {}) {
    this.coreDir = path.resolve(workspaceRoot, 'ruangkit-core');
    this.distDir = path.resolve(this.coreDir, 'dist');
    this.installerDir = path.resolve(this.coreDir, 'installer');
    this.releasedAt = new Date().toISOString();
    this.publicAssetBaseUrl = normalizeAssetBaseUrl(options.publicAssetBaseUrl || '');
  }

  getPublicAssetBaseUrl(): string {
    return this.publicAssetBaseUrl;
  }

  getCoreVersion(): string {
    try {
      const cargoPath = path.resolve(this.coreDir, 'Cargo.toml');
      const cargoText = fs.readFileSync(cargoPath, 'utf8');
      const version = parseCargoPackageVersion(cargoText);
      if (version) return version;
    } catch {
      // Go fixture/version fallback for legacy installer tests only.
    }
    try {
      const modelsPath = path.resolve(this.coreDir, 'internal', 'domain', 'models.go');
      const text = fs.readFileSync(modelsPath, 'utf8');
      const match = /CoreVersion\s*=\s*"([^"]+)"/.exec(text);
      if (match?.[1]) return match[1].trim();
    } catch {
      // fallback
    }
    return '1.3.0';
  }

  private getFileMeta(filePath: string): { sizeBytes: number; sha256: string } {
    const stat = fs.statSync(filePath);
    const cached = this.hashCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return { sizeBytes: cached.size, sha256: cached.sha256 };
    }
    const bytes = fs.readFileSync(filePath);
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    this.hashCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, sha256 });
    return { sizeBytes: stat.size, sha256 };
  }

  resolveBinaryAsset(filename: string): string | null {
    const clean = filename.trim();
    if (!SAFE_BINARY_NAME_RE.test(clean)) {
      return null;
    }
    const candidate = path.resolve(this.distDir, clean);
    if (!candidate.startsWith(this.distDir + path.sep)) {
      return null;
    }
    try {
      const realDistDir = fs.realpathSync(this.distDir);
      const realCandidate = fs.realpathSync(candidate);
      if (!isPathWithin(realDistDir, realCandidate)) return null;
      const stat = fs.statSync(realCandidate);
      if (!stat.isFile()) return null;
      return realCandidate;
    } catch {
      return null;
    }
  }

  private resolveDebAsset(version: string, arch: 'amd64' | 'arm64'): string | null {
    const clean = `ruangkit-core_${version}_${arch}.deb`;
    if (!SAFE_DEB_NAME_RE.test(clean)) return null;
    const candidate = path.resolve(this.distDir, clean);
    if (!candidate.startsWith(this.distDir + path.sep)) return null;
    try {
      const realDistDir = fs.realpathSync(this.distDir);
      const realCandidate = fs.realpathSync(candidate);
      if (!isPathWithin(realDistDir, realCandidate)) return null;
      const stat = fs.statSync(realCandidate);
      if (!stat.isFile()) return null;
      return realCandidate;
    } catch {
      return null;
    }
  }

  private packageFilename(def: PackageDef, version: string): string {
    switch (def.format) {
      case 'exe':
        return `RuangKitCore-Setup-windows-${def.arch}.exe`;
      case 'app':
        return `RuangKitCore-Installer-macOS-${def.arch}.zip`;
      case 'deb':
        return `ruangkit-core_${version}_${def.arch}.deb`;
      case 'setup':
        return `RuangKitCore-Setup-linux-${def.arch}`;
    }
  }

  buildClickablePackage(
    packageId: string,
    origin: string,
    cloudMqttBrokerUrl?: string
  ): ClickablePackageResult | null {
    const def = PACKAGE_DEFS.find((p) => p.id === packageId.trim());
    if (!def) return null;
    const version = this.getCoreVersion();
    const filename = this.packageFilename(def, version);

    if (def.format === 'deb' && def.debArch) {
      const debPath = this.resolveDebAsset(version, def.debArch);
      if (!debPath) return null;
      return {
        kind: 'file',
        filePath: debPath,
        filename,
        contentType: 'application/vnd.debian.binary-package',
      };
    }

    const binPath = this.resolveBinaryAsset(def.sourceBinary);
    if (!binPath) return null;

    if (def.format === 'exe') {
      return {
        kind: 'file',
        filePath: binPath,
        filename,
        contentType: 'application/vnd.microsoft.portable-executable',
      };
    }

    if (def.format === 'setup') {
      return {
        kind: 'file',
        filePath: binPath,
        filename,
        contentType: 'application/octet-stream',
      };
    }

    // macOS clickable .app bundle inside .zip (contains real Mach-O binary + seeded installer-config.json)
    const cleanOrigin = origin.replace(/\/+$/, '');
    const cleanMqtt = sanitizePublicMqttUrl(cloudMqttBrokerUrl);
    const binStat = fs.statSync(binPath);
    const packageKey = `${packageId}|${cleanOrigin}|${cleanMqtt}`;
    const packageSignature = `${binStat.size}:${binStat.mtimeMs}:${version}`;
    const cachedPackage = this.packageCache.get(packageKey);
    if (cachedPackage?.signature === packageSignature) return cachedPackage.result;
    const binBytes = fs.readFileSync(binPath);
    const nowSec = Math.floor(Date.now() / 1000);

    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Install RuangKitCore</string>
  <key>CFBundleDisplayName</key><string>Install RuangKitCore</string>
  <key>CFBundleIdentifier</key><string>io.ruangkit.core.installer</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleExecutable</key><string>InstallRuangKitCore</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict>
</plist>
`;

    const launcher = buildMacAppLauncher();

    const seedJson = JSON.stringify(
      {
        cloudBaseUrl: cleanOrigin,
        cloudMqttUrl: cleanMqtt,
      },
      null,
      2
    );

    const zipBuf = createZip([
      {
        relPath: 'Install RuangKitCore.app/Contents/Info.plist',
        content: Buffer.from(plist, 'utf8'),
        mode: 0o644,
        mtimeSec: nowSec,
      },
      {
        relPath: 'Install RuangKitCore.app/Contents/MacOS/InstallRuangKitCore',
        content: Buffer.from(launcher, 'utf8'),
        mode: 0o755,
        mtimeSec: nowSec,
      },
      {
        relPath: 'Install RuangKitCore.app/Contents/Resources/installer-config.json',
        content: Buffer.from(seedJson, 'utf8'),
        mode: 0o644,
        mtimeSec: nowSec,
      },
      {
        relPath: 'Install RuangKitCore.app/Contents/Resources/ruangkit-core',
        content: binBytes,
        mode: 0o755,
        mtimeSec: nowSec,
      },
    ]);

    const result: ClickablePackageResult = {
      kind: 'buffer',
      buffer: zipBuf,
      filename,
      contentType: 'application/zip',
    };
    this.packageCache.set(packageKey, { signature: packageSignature, result });
    return result;
  }

  async buildClickablePackageAsync(
    packageId: string,
    origin: string,
    cloudMqttBrokerUrl?: string
  ): Promise<ClickablePackageResult | null> {
    const def = PACKAGE_DEFS.find((candidate) => candidate.id === packageId.trim());
    if (!def || def.format !== 'app') return this.buildClickablePackage(packageId, origin, cloudMqttBrokerUrl);
    const version = this.getCoreVersion();
    const filename = this.packageFilename(def, version);
    const binPath = this.resolveBinaryAsset(def.sourceBinary);
    if (!binPath) return null;
    const cleanOrigin = origin.replace(/\/+$/, '');
    const cleanMqtt = sanitizePublicMqttUrl(cloudMqttBrokerUrl);
    const stat = await fs.promises.stat(binPath);
    const key = `${packageId}|${cleanOrigin}|${cleanMqtt}`;
    const signature = `${stat.size}:${stat.mtimeMs}:${version}`;
    const cached = this.packageCache.get(key);
    if (cached?.signature === signature) return cached.result;
    const buildKey = `${key}|${signature}`;
    const existingBuild = this.packageBuilds.get(buildKey);
    if (existingBuild) return existingBuild;
    const build = (async (): Promise<ClickablePackageResult> => {
      const binBytes = await fs.promises.readFile(binPath);
      const nowSec = Math.floor(Date.now() / 1000);
      const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleName</key><string>Install RuangKitCore</string><key>CFBundleDisplayName</key><string>Install RuangKitCore</string><key>CFBundleIdentifier</key><string>io.ruangkit.core.installer</string><key>CFBundleVersion</key><string>${version}</string><key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleExecutable</key><string>InstallRuangKitCore</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`;
      const launcher = buildMacAppLauncher();
      const config = Buffer.from(JSON.stringify({ cloudBaseUrl: cleanOrigin, cloudMqttUrl: cleanMqtt }, null, 2));
      const buffer = await createZipAsync([
        { relPath: 'Install RuangKitCore.app/Contents/Info.plist', content: Buffer.from(plist), mode: 0o644, mtimeSec: nowSec },
        { relPath: 'Install RuangKitCore.app/Contents/MacOS/InstallRuangKitCore', content: Buffer.from(launcher), mode: 0o755, mtimeSec: nowSec },
        { relPath: 'Install RuangKitCore.app/Contents/Resources/installer-config.json', content: config, mode: 0o644, mtimeSec: nowSec },
        { relPath: 'Install RuangKitCore.app/Contents/Resources/ruangkit-core', content: binBytes, mode: 0o755, mtimeSec: nowSec },
      ]);
      const result: ClickablePackageResult = { kind: 'buffer', buffer, filename, contentType: 'application/zip' };
      this.packageCache.set(key, { signature, result });
      return result;
    })();
    this.packageBuilds.set(buildKey, build);
    try {
      return await build;
    } finally {
      if (this.packageBuilds.get(buildKey) === build) this.packageBuilds.delete(buildKey);
    }
  }

  getManifest(origin: string, cloudMqttBrokerUrl?: string, assetBaseUrlOverride?: string): CoreInstallerManifest {
    const base = origin.replace(/\/+$/, '');
    const safeMqtt = sanitizePublicMqttUrl(cloudMqttBrokerUrl);
    const version = this.getCoreVersion();
    const assetBase = normalizeAssetBaseUrl(assetBaseUrlOverride ?? this.publicAssetBaseUrl);

    const binaries: CoreBinaryTarget[] = BINARY_TARGETS.map((target) => {
      const resolved = this.resolveBinaryAsset(target.filename);
      const url = assetBase
        ? `${assetBase}/binaries/${target.filename}`
        : `/api/installer/core/binary/${target.filename}`;
      if (!resolved) {
        return {
          os: target.os,
          arch: target.arch,
          filename: target.filename,
          available: false,
          url,
        };
      }
      const meta = this.getFileMeta(resolved);
      return {
        os: target.os,
        arch: target.arch,
        filename: target.filename,
        available: true,
        url,
        sizeBytes: meta.sizeBytes,
        sha256: meta.sha256,
      };
    });

    const packages: CoreInstallerPackage[] = PACKAGE_DEFS.map((def) => {
      const filename = this.packageFilename(def, version);
      const url = assetBase
        ? `${assetBase}/packages/${filename}`
        : `/api/installer/core/package/${def.id}`;
      let resolved: string | null = null;
      if (def.format === 'deb' && def.debArch) {
        resolved = this.resolveDebAsset(version, def.debArch);
      } else {
        resolved = this.resolveBinaryAsset(def.sourceBinary);
      }
      if (!resolved) {
        return {
          id: def.id,
          os: def.os,
          arch: def.arch,
          label: def.label,
          format: def.format,
          filename,
          available: false,
          primary: def.primary,
          url,
        };
      }
      const stat = fs.statSync(resolved);
      const estSize = def.format === 'app' ? Math.round(stat.size * 0.42) : stat.size;
      return {
        id: def.id,
        os: def.os,
        arch: def.arch,
        label: def.label,
        format: def.format,
        filename,
        available: true,
        primary: def.primary,
        url,
        sizeBytes: estSize,
      };
    });

    const prebuiltAvailableCount = binaries.filter((b) => b.available).length;
    const unixScriptUrl = assetBase ? `${assetBase}/install.sh` : `${base}/api/installer/core/install.sh`;
    const windowsScriptUrl = assetBase ? `${assetBase}/install.ps1` : `${base}/api/installer/core/install.ps1`;

    return {
      version,
      releasedAt: this.releasedAt,
      cloudBaseUrl: base,
      cloudMqttUrl: safeMqtt,
      ...(assetBase ? { assetBaseUrl: assetBase } : {}),
      prebuiltAvailableCount,
      scripts: {
        unix: assetBase ? unixScriptUrl : '/api/installer/core/install.sh',
        windows: assetBase ? windowsScriptUrl : '/api/installer/core/install.ps1',
      },
      commands: {
        unix: `curl -fsSL ${unixScriptUrl} | sh`,
        windows: `irm ${windowsScriptUrl} | iex`,
      },
      bundleTarGzUrl: assetBase
        ? `${assetBase}/ruangkit-core-v${version}.tar.gz`
        : '/api/installer/core/bundle?format=tar.gz',
      bundleZipUrl: assetBase
        ? `${assetBase}/ruangkit-core-v${version}.zip`
        : '/api/installer/core/bundle?format=zip',
      packages,
      binaries,
    };
  }

  renderInstallScript(
    target: 'sh' | 'ps1',
    origin: string,
    cloudMqttBrokerUrl?: string,
    assetBaseUrlOverride?: string
  ): string {
    const file = target === 'sh' ? 'install.sh' : 'install.ps1';
    const scriptPath = path.resolve(this.installerDir, file);
    if (!scriptPath.startsWith(this.installerDir + path.sep)) {
      throw new Error('Invalid installer script path.');
    }
    const raw = fs.readFileSync(scriptPath, 'utf8');
    const cleanOrigin = origin.replace(/\/+$/, '');
    const cleanMqtt = sanitizePublicMqttUrl(cloudMqttBrokerUrl);
    const cleanAssetBase = normalizeAssetBaseUrl(assetBaseUrlOverride ?? this.publicAssetBaseUrl);
    return raw
      .replaceAll('__RUANGKIT_CLOUD_URL__', cleanOrigin)
      .replaceAll('__RUANGKIT_CLOUD_MQTT_URL__', cleanMqtt)
      .replaceAll('__RUANGKIT_ASSET_BASE_URL__', cleanAssetBase);
  }

  private collectCoreFiles(): ArchiveEntry[] {
    const entries: ArchiveEntry[] = [];
    let realCoreDir: string;
    try {
      realCoreDir = fs.realpathSync(this.coreDir);
    } catch {
      return entries;
    }
    const walk = (dir: string) => {
      const items = fs.readdirSync(dir, { withFileTypes: true });
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        if (item.isSymbolicLink()) continue;
        const abs = path.resolve(dir, item.name);
        if (!abs.startsWith(this.coreDir + path.sep)) continue;
        if (item.isDirectory()) {
          if (EXCLUDED_DIR_NAMES.has(item.name)) continue;
          walk(abs);
          continue;
        }
        if (!item.isFile()) continue;
        if (!isAllowedCoreBundleFile(item.name)) continue;
        let realFile: string;
        try {
          realFile = fs.realpathSync(abs);
        } catch {
          continue;
        }
        if (!isPathWithin(realCoreDir, realFile)) continue;
        const rel = path.relative(realCoreDir, realFile).replace(/\\/g, '/');
        const stat = fs.statSync(realFile);
        if (!stat.isFile()) continue;
        const content = fs.readFileSync(realFile);
        const mode = rel.endsWith('.sh') ? 0o755 : 0o644;
        entries.push({
          relPath: `ruangkit-core/${rel}`,
          content,
          mode,
          mtimeSec: Math.floor(stat.mtimeMs / 1000),
        });
      }
    };
    walk(this.coreDir);
    return entries;
  }

  private async collectCoreFilesAsync(): Promise<ArchiveEntry[]> {
    const entries: ArchiveEntry[] = [];
    let realCoreDir: string;
    try {
      realCoreDir = await fs.promises.realpath(this.coreDir);
    } catch {
      return entries;
    }
    const walk = async (dir: string): Promise<void> => {
      const items = await fs.promises.readdir(dir, { withFileTypes: true });
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        if (item.isSymbolicLink()) continue;
        const abs = path.resolve(dir, item.name);
        if (!abs.startsWith(this.coreDir + path.sep)) continue;
        if (item.isDirectory()) {
          if (!EXCLUDED_DIR_NAMES.has(item.name)) await walk(abs);
          continue;
        }
        if (!item.isFile() || !isAllowedCoreBundleFile(item.name)) continue;
        let realFile: string;
        try {
          realFile = await fs.promises.realpath(abs);
        } catch {
          continue;
        }
        if (!isPathWithin(realCoreDir, realFile)) continue;
        const rel = path.relative(realCoreDir, realFile).replace(/\\/g, '/');
        const stat = await fs.promises.stat(realFile);
        if (!stat.isFile()) continue;
        entries.push({
          relPath: `ruangkit-core/${rel}`,
          content: await fs.promises.readFile(realFile),
          mode: rel.endsWith('.sh') ? 0o755 : 0o644,
          mtimeSec: Math.floor(stat.mtimeMs / 1000),
        });
      }
    };
    await walk(this.coreDir);
    return entries;
  }

  buildCoreBundle(format: 'tar.gz' | 'zip'): { filename: string; contentType: string; buffer: Buffer } {
    const signature = this.getCoreFilesSignature();
    const cached = this.bundleCache.get(format);
    if (cached?.signature === signature) return cached.result;
    const version = this.getCoreVersion();
    const entries = this.collectCoreFiles();
    const result = format === 'zip'
      ? { filename: `ruangkit-core-v${version}.zip`, contentType: 'application/zip', buffer: createZip(entries) }
      : { filename: `ruangkit-core-v${version}.tar.gz`, contentType: 'application/gzip', buffer: createTarGz(entries) };
    this.bundleCache.set(format, { signature, result });
    return result;
  }

  async buildCoreBundleAsync(format: 'tar.gz' | 'zip'): Promise<{ filename: string; contentType: string; buffer: Buffer }> {
    const signature = await this.getCoreFilesSignatureAsync();
    const cached = this.bundleCache.get(format);
    if (cached?.signature === signature) return cached.result;
    const buildKey = `${format}|${signature}`;
    const existingBuild = this.bundleBuilds.get(buildKey);
    if (existingBuild) return existingBuild;
    const build = (async () => {
      const version = this.getCoreVersion();
      const entries = await this.collectCoreFilesAsync();
      const result = format === 'zip'
        ? { filename: `ruangkit-core-v${version}.zip`, contentType: 'application/zip', buffer: await createZipAsync(entries) }
        : { filename: `ruangkit-core-v${version}.tar.gz`, contentType: 'application/gzip', buffer: await createTarGzAsync(entries) };
      this.bundleCache.set(format, { signature, result });
      return result;
    })();
    this.bundleBuilds.set(buildKey, build);
    try {
      return await build;
    } finally {
      if (this.bundleBuilds.get(buildKey) === build) this.bundleBuilds.delete(buildKey);
    }
  }

  private getCoreFilesSignature(): string {
    const rows: string[] = [];
    let realCoreDir: string;
    try {
      realCoreDir = fs.realpathSync(this.coreDir);
    } catch {
      return '';
    }
    const walk = (dir: string) => {
      let files: fs.Dirent[];
      try { files = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      files.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of files) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        try {
          if (entry.isDirectory()) {
            if (!EXCLUDED_DIR_NAMES.has(entry.name)) walk(full);
            continue;
          }
          if (!entry.isFile() || !isAllowedCoreBundleFile(entry.name)) continue;
          const realFile = fs.realpathSync(full);
          if (!isPathWithin(realCoreDir, realFile)) continue;
          const stat = fs.statSync(realFile);
          if (stat.isFile()) rows.push(`${path.relative(realCoreDir, realFile)}:${stat.size}:${stat.mtimeMs}`);
        } catch { /* file was removed during scan */ }
      }
    };
    walk(this.coreDir);
    return rows.join('|');
  }

  private async getCoreFilesSignatureAsync(): Promise<string> {
    const rows: string[] = [];
    let realCoreDir: string;
    try {
      realCoreDir = await fs.promises.realpath(this.coreDir);
    } catch {
      return '';
    }
    const walk = async (dir: string): Promise<void> => {
      let items: fs.Dirent[];
      try { items = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        const full = path.join(dir, item.name);
        if (item.isSymbolicLink()) continue;
        if (item.isDirectory()) {
          if (!EXCLUDED_DIR_NAMES.has(item.name)) await walk(full);
        } else if (item.isFile() && isAllowedCoreBundleFile(item.name)) {
          try {
            const realFile = await fs.promises.realpath(full);
            if (!isPathWithin(realCoreDir, realFile)) continue;
            const stat = await fs.promises.stat(realFile);
            if (stat.isFile()) rows.push(`${path.relative(realCoreDir, realFile)}:${stat.size}:${stat.mtimeMs}`);
          } catch {
            // The file may have been removed or replaced during the scan.
          }
        }
      }
    };
    await walk(this.coreDir);
    return rows.join('|');
  }
}
