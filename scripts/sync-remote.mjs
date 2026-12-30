#!/usr/bin/env node
// Reproducible, fail-closed source snapshot sync to a remote compute host.
// Local remains authoritative. Only allowlisted tracked source files plus
// explicitly approved new source files are archived; secrets, databases,
// dependencies and generated outputs are denied. Extraction happens in a fresh
// isolated job directory with checksum verification before extraction, while
// persistent build caches live outside the job directory.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TOP_LEVEL_ALLOWED = new Set([
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'tsconfig.base.json',
  'vitest.config.ts',
  '.gitignore',
  '.env.example',
  'README.md',
  'AGENTS.md',
  'metadata.json',
  'server.ts',
  'vite.config.ts',
  'index.html',
]);

const ALLOWED_ROOTS = [
  'apps/', 'packages/', 'src/', 'server/', 'scripts/', 'docs/', 'ruangkit-core/', 'public/', '.github/',
];
const DENY_SEGMENTS = new Set([
  'node_modules',
  'target',
  'dist',
  '.tsbuild',
  'coverage',
  '.git',
  'data',
  '.vite',
  'build',
  '__pycache__',
]);
const DENY_EXTENSIONS = new Set([
  '.db',
  '.db-shm',
  '.db-wal',
  '.sqlite',
  '.sqlite3',
  '.pem',
  '.key',
  '.crt',
  '.p12',
  '.pfx',
  '.jks',
  '.log',
  '.bak',
  '.tok',
  '.secret',
]);
const TRACKED_ALLOWED_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mjs', '.cjs', '.js', '.jsx', '.json', '.md', '.css', '.html',
  '.rs', '.toml', '.lock', '.sh', '.ps1', '.yml', '.yaml', '.sql', '.example',
  '.conf', '.orig', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.mp4',
]);
const UNTRACKED_ALLOWED_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mjs', '.cjs', '.js', '.jsx', '.rs', '.toml', '.sh', '.ps1', '.yml', '.yaml', '.md',
]);
const UNTRACKED_ALLOWED_EXACT_PATHS = new Set(['docs/integrations/node-red-flow.json']);
const UNTRACKED_ALLOWED_BASENAMES = new Set([
  'package.json',
  'tsconfig.json',
  'tsconfig.base.json',
  'tsconfig.test.json',
  'vitest.config.ts',
]);
const ALLOWED_BASENAMES = new Set([
  'Dockerfile',
  'Cargo.lock',
  'Cargo.toml',
  '.gitignore',
  '.cargo-ok',
  '.cargo_vcs_info.json',
]);
const ALLOWED_SECRET_NAMED_SOURCE = new Set(['secret_store.rs']);

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function normalize(relative) {
  return relative.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function isApprovedSnapshotFile(relativePath, { untracked = false } = {}) {
  const relative = normalize(relativePath);
  if (!relative || relative.startsWith('/') || relative.includes('\0')) return false;
  const segments = relative.split('/');
  if (segments.some((segment) => DENY_SEGMENTS.has(segment))) return false;
  if (segments.some((segment) => segment === '..' || segment === '.')) return false;
  const baseName = segments[segments.length - 1];
  const lowerBase = baseName.toLowerCase();
  const extension = path.posix.extname(lowerBase);
  if (lowerBase === '.env' || (lowerBase.startsWith('.env.') && lowerBase !== '.env.example')) {
    return false;
  }
  if (DENY_EXTENSIONS.has(extension)) return false;
  if (
    /(?:^|[._-])(service[-_]?account|credentials?|secrets?)(?:[._-]|$)/i.test(baseName) &&
    !ALLOWED_SECRET_NAMED_SOURCE.has(lowerBase)
  ) {
    return false;
  }
  if (segments.length === 1) {
    return TOP_LEVEL_ALLOWED.has(relative);
  }
  if (!ALLOWED_ROOTS.some((root) => relative.startsWith(root))) return false;
  if (untracked) {
    if (segments[0] === 'docs' && extension !== '.md' && !UNTRACKED_ALLOWED_EXACT_PATHS.has(relative)) {
      return false;
    }
    if (
      relative.startsWith('ruangkit-core/contracts/fixtures/') &&
      extension === '.json'
    ) {
      return true;
    }
    if (!UNTRACKED_ALLOWED_EXTENSIONS.has(extension) && !UNTRACKED_ALLOWED_BASENAMES.has(baseName)) {
      return false;
    }
    return true;
  }
  if (segments[0] === 'docs' && !['.md', '.json', '.example'].includes(extension)) return false;
  return TRACKED_ALLOWED_EXTENSIONS.has(extension) || ALLOWED_BASENAMES.has(baseName);
}

function git(root, args) {
  const result = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new Error(`git ${args.join(' ')} failed: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || '').trim()}`);
  }
  return result.stdout;
}

export function collectSnapshotFiles(root, options = {}) {
  const includeUntracked = options.includeUntracked !== false;
  const tracked = new Set(
    git(root, ['ls-files', '-z', '--cached']).split('\0').filter(Boolean).map(normalize)
  );
  const untracked = includeUntracked
    ? new Set(
        git(root, ['ls-files', '-z', '--others', '--exclude-standard'])
          .split('\0')
          .filter(Boolean)
          .map(normalize)
      )
    : new Set();
  const files = [];
  const rejected = [];
  for (const relative of [...new Set([...tracked, ...untracked])].sort()) {
    const absolute = path.join(root, relative);
    let stat;
    try {
      stat = fs.statSync(absolute);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const isUntracked = untracked.has(relative);
    if (!isApprovedSnapshotFile(relative, { untracked: isUntracked })) {
      rejected.push({ path: relative, reason: isUntracked ? 'untracked path not allowlisted/denied' : 'denied path' });
      continue;
    }
    files.push(relative);
  }
  const entries = files.map((relative) => ({
    path: relative,
    sha256: sha256File(path.join(root, relative)),
    size: fs.statSync(path.join(root, relative)).size,
  }));
  const digest = sha256Buffer(
    Buffer.from(entries.map((entry) => `${entry.path}\0${entry.sha256}`).join('\n'), 'utf8')
  );
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  const status = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
  return {
    files,
    entries,
    rejected,
    digest,
    fileCount: files.length,
    commit: head.status === 0 && head.stdout.trim() ? head.stdout.trim() : null,
    dirty: status.status === 0 ? status.stdout.trim().length > 0 : null,
  };
}

export function createSnapshotArchive(root, files) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-snapshot-'));
  const archivePath = path.join(tempDir, 'snapshot.tar.gz');
  try {
    const input = `${files.join('\0')}\0`;
    const result = spawnSync(
      'tar',
      [
        '--create',
        '--gzip',
        '--file',
        archivePath,
        '--directory',
        root,
        '--null',
        '--files-from',
        '-',
        '--owner',
        '0',
        '--group',
        '0',
        '--numeric-owner',
      ],
      { input, encoding: 'binary', maxBuffer: 256 * 1024 * 1024 }
    );
    if (result.error) throw new Error(`tar failed: ${result.error.message}`);
    if (result.status !== 0) {
      throw new Error(`tar failed: ${String(result.stderr || '').trim()}`);
    }
    const buffer = fs.readFileSync(archivePath);
    return { buffer, sha256: sha256Buffer(buffer), archivePath: null };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function remoteRootExpression(remoteRoot) {
  if (!/^[A-Za-z0-9._/-]+$/.test(remoteRoot) || remoteRoot.includes('..')) {
    throw new Error(`Invalid remote root: ${remoteRoot}`);
  }
  return remoteRoot.startsWith('/')
    ? shellQuote(remoteRoot)
    : `"$HOME"/${shellQuote(remoteRoot)}`;
}

function ssh(host, command, options = {}) {
  const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host, command];
  const result = spawnSync('ssh', args, {
    input: options.input,
    encoding: options.encoding,
    stdio: options.stdio || ['pipe', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new Error(`ssh failed: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = `${result.stderr || ''}\n${result.stdout || ''}`.trim();
    throw new Error(`remote command failed (${result.status}): ${detail}`);
  }
  return result;
}

export function parseSyncArgs(argv) {
  const options = {
    host: 'sandbox',
    remoteRoot: 'rk-issue5',
    localRoot: process.cwd(),
    run: null,
    includeUntracked: true,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--tracked-only') {
      options.includeUntracked = false;
      continue;
    }
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`);
    if (arg === '--host') options.host = value;
    else if (arg === '--remote-root') options.remoteRoot = value;
    else if (arg === '--local-root') options.localRoot = path.resolve(value);
    else if (arg === '--job') options.job = value;
    else if (arg === '--run') options.run = value;
    else throw new Error(`Unknown argument: ${arg}`);
    index += 1;
  }
  if (options.job && !/^[A-Za-z0-9._-]+$/.test(options.job)) {
    throw new Error('Invalid job name');
  }
  return options;
}

export function syncRemote(options) {
  const root = path.resolve(options.localRoot);
  const snapshot = collectSnapshotFiles(root, options);
  const jobId = options.job || snapshot.digest.slice(0, 16);
  const archive = createSnapshotArchive(root, snapshot.files);
  const rootExpr = remoteRootExpression(options.remoteRoot);
  const jobExpr = `${rootExpr}/jobs/${jobId}`;
  const incomingExpr = `${rootExpr}/.incoming/${jobId}.tgz`;
  const cacheExpr = `${rootExpr}/caches`;
  ssh(
    options.host,
    `set -eu; mkdir -p ${rootExpr}/jobs ${rootExpr}/.incoming ${rootExpr}/caches/cargo-target ${rootExpr}/caches/npm; rm -f ${incomingExpr}; cat > ${incomingExpr}`,
    { input: archive.buffer }
  );
  const metadata = {
    schemaVersion: 1,
    snapshotDigest: snapshot.digest,
    archiveSha256: archive.sha256,
    fileCount: snapshot.fileCount,
    commit: snapshot.commit,
    dirty: snapshot.dirty,
    jobId,
  };
  const metadataJson = JSON.stringify(metadata);
  const verifyAndExtract = [
    'set -eu',
    `incoming=${incomingExpr}`,
    `job=${jobExpr}`,
    `actual="$(sha256sum "$incoming" | awk '{print $1}')"`,
    `[ "$actual" = ${shellQuote(archive.sha256)} ] || { echo "snapshot archive checksum mismatch: expected ${archive.sha256} got $actual" >&2; rm -f "$incoming"; exit 1; }`,
    `find ${rootExpr}/jobs -mindepth 1 -maxdepth 1 -type d ! -name ${shellQuote(jobId)} -exec rm -rf {} +`,
    'rm -rf "$job"',
    'mkdir -p "$job"',
    'tar -xzf "$incoming" -C "$job"',
    'rm -f "$incoming"',
    `printf '%s\\n' ${shellQuote(metadataJson)} > "$job/.rk-snapshot.json"`,
    `echo "Synced snapshot ${snapshot.digest} (${snapshot.fileCount} files, commit ${snapshot.commit || 'none'}${snapshot.dirty ? ' dirty' : ''}) to $job"`,
  ].join('; ');
  ssh(options.host, verifyAndExtract);
  let runStatus = 0;
  if (options.run) {
    const command = [
      'set -eu',
      `export CARGO_TARGET_DIR=${cacheExpr}/cargo-target`,
      `export npm_config_cache=${cacheExpr}/npm`,
      `cd ${jobExpr}`,
      `sh -c ${shellQuote(options.run)}`,
    ].join('; ');
    const result = spawnSync(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', options.host, command],
      { stdio: 'inherit' }
    );
    runStatus = result.status ?? 1;
  }
  return { ...snapshot, jobId, archiveSha256: archive.sha256, metadata, status: runStatus, jobExpr };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let options;
  try {
    options = parseSyncArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  try {
    const result = syncRemote(options);
    process.exit(result.status || 0);
  } catch (error) {
    console.error(`Remote sync failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
