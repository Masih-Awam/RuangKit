#!/usr/bin/env node
// Reproducible, fail-closed source snapshot sync to a remote compute host.
// Local remains authoritative. Only allowlisted tracked/staged source files
// plus explicitly approved new source paths are archived; secrets, databases,
// dependencies and generated outputs are denied. Each sync creates a fresh,
// unique job directory and never removes other jobs. Extraction verifies the
// archive checksum first and then verifies every extracted file digest against
// the locally collected metadata. Shared mutable caches are preserved and
// serialized for --run commands.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORE_INPUT_POLICY_VERSION, listCoreBuildInputs } from './lib/core-build-inputs.mjs';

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
  'LICENSE',
  'NOTICE',
  'THIRD_PARTY_NOTICES.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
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
const SAFE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function normalize(relative) {
  return relative.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function validateSshHost(host) {
  if (typeof host !== 'string' || !SAFE_NAME_PATTERN.test(host)) {
    throw new Error(`Invalid SSH host alias: ${String(host)}`);
  }
  return host;
}

export function validateRemoteRoot(remoteRoot) {
  if (typeof remoteRoot !== 'string' || !remoteRoot) {
    throw new Error(`Invalid remote root: ${String(remoteRoot)}`);
  }
  if (
    remoteRoot.startsWith('/') ||
    remoteRoot.includes('\\') ||
    remoteRoot.includes('\0') ||
    remoteRoot.split('/').some((segment) => !SAFE_NAME_PATTERN.test(segment))
  ) {
    throw new Error(`Invalid remote root: ${remoteRoot}`);
  }
  return remoteRoot;
}

export function validateJobName(job) {
  if (typeof job !== 'string' || !SAFE_NAME_PATTERN.test(job) || job === '.' || job === '..') {
    throw new Error(`Invalid job name: ${String(job)}`);
  }
  return job;
}

export function validateIncludePath(relativePath) {
  if (typeof relativePath !== 'string' || !relativePath) {
    throw new Error('Snapshot include path is missing');
  }
  const normalized = normalize(relativePath);
  if (
    !normalized ||
    normalized.startsWith('/') ||
    normalized.includes('\0') ||
    normalized.includes('\\') ||
    normalized.split('/').some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error(`Unsafe snapshot include path: ${relativePath}`);
  }
  return normalized;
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

function lstatSnapshotFile(root, relative, { explicit = false } = {}) {
  const absolute = path.join(root, relative);
  let stat;
  try {
    stat = fs.lstatSync(absolute);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      if (explicit) throw new Error(`Included snapshot path is missing: ${relative}`);
      return null;
    }
    throw error;
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`Snapshot path must not be a symbolic link: ${relative}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Snapshot path must be a regular file: ${relative}`);
  }
  return stat;
}

export function collectSnapshotFiles(root, options = {}) {
  const includePaths = (options.includePaths || []).map(validateIncludePath);
  const explicit = new Set(includePaths);
  const cached = new Set(
    git(root, ['ls-files', '-z', '--cached']).split('\0').filter(Boolean).map(normalize)
  );
  const requiredCoreInputs = listCoreBuildInputs(root);
  const files = [];
  const rejected = [];
  for (const relative of [...new Set([...cached, ...explicit])].sort()) {
    const isExplicit = explicit.has(relative);
    const isTracked = cached.has(relative);
    const stat = lstatSnapshotFile(root, relative, { explicit: isExplicit });
    if (!stat) continue;
    if (!isApprovedSnapshotFile(relative, { untracked: !isTracked })) {
      if (isExplicit) {
        throw new Error(`Explicitly included snapshot path is denied by policy: ${relative}`);
      }
      rejected.push({
        path: relative,
        reason: isTracked ? 'denied path' : 'untracked path not allowlisted/denied',
      });
      continue;
    }
    files.push(relative);
  }
  const entries = files.map((relative) => {
    const absolute = path.join(root, relative);
    const stat = lstatSnapshotFile(root, relative);
    return { path: relative, sha256: sha256File(absolute), size: stat.size };
  });
  const selected = new Set(files);
  const missingCoreInputs = requiredCoreInputs.filter((relative) => !selected.has(relative));
  if (missingCoreInputs.length > 0) {
    const rejectedPaths = new Set(rejected.map((item) => item.path));
    const details = missingCoreInputs.map((relative) =>
      rejectedPaths.has(relative)
        ? `${relative} (denied by snapshot policy)`
        : `${relative} (not in tracked/staged snapshot; approve with --include <path> or stage/commit)`
    );
    throw new Error(
      `Snapshot is missing required Core build inputs (policy v${CORE_INPUT_POLICY_VERSION}): ${details.join(', ')}.`
    );
  }
  const omitted = [];
  const untrackedPaths = git(root, ['ls-files', '-z', '--others', '--exclude-standard'])
    .split('\0')
    .filter(Boolean)
    .map(normalize);
  for (const relative of untrackedPaths) {
    if (explicit.has(relative) || cached.has(relative)) continue;
    if (isApprovedSnapshotFile(relative, { untracked: true })) {
      omitted.push({
        path: relative,
        reason: 'untracked source excluded by default; pass --include <path> to approve explicitly',
      });
    }
  }
  const digest = sha256Buffer(
    Buffer.from(entries.map((entry) => `${entry.path}\0${entry.sha256}`).join('\n'), 'utf8')
  );
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  const status = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
  return {
    files,
    entries,
    rejected,
    omitted,
    requiredCoreInputs,
    digest,
    fileCount: files.length,
    commit: head.status === 0 && head.stdout.trim() ? head.stdout.trim() : null,
    dirty: status.status === 0 ? status.stdout.trim().length > 0 : null,
  };
}

export function verifySnapshotUnchanged(root, entries) {
  for (const entry of entries) {
    const absolute = path.join(root, entry.path);
    let stat;
    try {
      stat = fs.lstatSync(absolute);
    } catch (error) {
      throw new Error(
        `Local snapshot source changed during snapshot preparation: ${entry.path} (${error instanceof Error ? error.message : String(error)})`
      );
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Local snapshot source changed during snapshot preparation: ${entry.path}`);
    }
    if (stat.size !== entry.size || sha256File(absolute) !== entry.sha256) {
      throw new Error(`Local snapshot source changed during snapshot preparation: ${entry.path}`);
    }
  }
  return true;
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
  validateRemoteRoot(remoteRoot);
  return `"$HOME"/${shellQuote(remoteRoot)}`;
}

const REMOTE_VERIFY_SCRIPT = [
  "const fs=require('fs'),path=require('path'),crypto=require('crypto');",
  'const [jobDir,manifestPath]=process.argv.slice(-2);',
  "const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));",
  "const h=b=>crypto.createHash('sha256').update(b).digest('hex');",
  'const entries=manifest.entries||[];',
  'const expected=new Map();',
  "for(const e of entries){if(!e||typeof e.path!=='string'||typeof e.sha256!=='string')throw new Error('invalid snapshot manifest entry');expected.set(e.path,e.sha256);}",
  'const seen=new Set();',
  'function walk(dir,base){',
  'for(const entry of fs.readdirSync(dir,{withFileTypes:true})){',
  "const rel=base?base+'/'+entry.name:entry.name;const abs=path.join(dir,entry.name);const st=fs.lstatSync(abs);",
  "if(st.isSymbolicLink())throw new Error('snapshot contains symbolic link: '+rel);",
  "if(st.isDirectory()){walk(abs,rel);continue;}",
  "if(!st.isFile())throw new Error('snapshot contains non-regular entry: '+rel);",
  'seen.add(rel);',
  "if(!expected.has(rel))throw new Error('unexpected snapshot file: '+rel);",
  "if(h(fs.readFileSync(abs))!==expected.get(rel))throw new Error('snapshot file digest mismatch: '+rel);",
  '}}',
  "walk(jobDir,'');",
  "for(const rel of expected.keys())if(!seen.has(rel))throw new Error('missing snapshot file: '+rel);",
  'const sorted=entries.slice().sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);',
  "const rows=sorted.map(e=>e.path+'\\0'+e.sha256).join('\\n');",
  "if(h(Buffer.from(rows,'utf8'))!==manifest.snapshotDigest)throw new Error('snapshot overall digest mismatch');",
  "if(entries.length!==manifest.fileCount)throw new Error('snapshot file count mismatch');",
].join('');

function ssh(host, command, options = {}) {
  validateSshHost(host);
  const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host, command];
  const result = spawnSync('ssh', args, {
    input: options.input,
    encoding: options.encoding || 'utf8',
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

function executeSsh(host, command, options, deps) {
  const runner = deps.ssh || ssh;
  return runner(host, command, options);
}

function generateJobId(digest) {
  const suffix = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  return validateJobName(`snapshot-${digest.slice(0, 12)}-${suffix}`);
}

function jobLockExpression(rootExpr, jobId) {
  validateJobName(jobId);
  return `${rootExpr}/locks/job-${jobId}.lock`;
}

export function buildRemoteRunCommand(runCommand, { rootExpr, cacheExpr, jobExpr, jobLockExpr }) {
  return [
    'set -eu',
    `mkdir -p ${cacheExpr}/cargo-target ${cacheExpr}/npm ${rootExpr}/locks`,
    `export CARGO_TARGET_DIR=${cacheExpr}/cargo-target`,
    `export npm_config_cache=${cacheExpr}/npm`,
    `exec 9>${rootExpr}/locks/run.lock`,
    'flock -x 9',
    `exec 8>${jobLockExpr}`,
    'flock -x 8',
    `jobState=${jobExpr}/.rk-state`,
    `printf 'running\\n' > "$jobState.tmp"`,
    `mv "$jobState.tmp" "$jobState"`,
    `trap 'rc=$?; printf "completed\\n" > "$jobState.tmp" 2>/dev/null || true; mv "$jobState.tmp" "$jobState" 2>/dev/null || true; exit "$rc"' EXIT`,
    `cd ${jobExpr}`,
    `sh -c ${shellQuote(runCommand)}`,
  ].join('; ');
}

export function cleanupRemoteJob(options, deps = {}) {
  const host = validateSshHost(options.host);
  const rootExpr = remoteRootExpression(options.remoteRoot);
  const jobId = validateJobName(options.job || options.cleanupJob);
  const jobExpr = `${rootExpr}/jobs/${jobId}`;
  const jobLockExpr = jobLockExpression(rootExpr, jobId);
  const command = [
    'set -eu',
    `job=${jobExpr}`,
    `lock=${jobLockExpr}`,
    '[ -f "$job/.rk-snapshot.json" ] || { echo "Refusing to remove job without snapshot metadata: $job" >&2; exit 1; }',
    '[ -f "$job/.rk-state" ] || { echo "Refusing to remove job without lifecycle state: $job" >&2; exit 1; }',
    'state="$(cat "$job/.rk-state")"',
    'case "$state" in idle|completed) ;; *) echo "Refusing to remove active job $job (state=$state)" >&2; exit 1;; esac',
    `mkdir -p ${rootExpr}/locks`,
    'exec 8>"$lock"',
    'if ! flock -n 8; then echo "Refusing to remove busy job $job (lock held)" >&2; exit 1; fi',
    'state="$(cat "$job/.rk-state" 2>/dev/null || true)"',
    'case "$state" in idle|completed) ;; *) echo "Refusing to remove active job $job (state=$state)" >&2; exit 1;; esac',
    'rm -rf -- "$job"',
    'echo "Removed completed job $job"',
  ].join('; ');
  return executeSsh(host, command, {}, deps);
}

export function parseSyncArgs(argv) {
  const options = {
    host: 'sandbox',
    remoteRoot: 'rk-issue5',
    localRoot: process.cwd(),
    run: null,
    includePaths: [],
    job: undefined,
    cleanupJob: undefined,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--tracked-only') continue;
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`);
    if (arg === '--host') options.host = value;
    else if (arg === '--remote-root') options.remoteRoot = value;
    else if (arg === '--local-root') options.localRoot = path.resolve(value);
    else if (arg === '--job') options.job = value;
    else if (arg === '--cleanup-job') options.cleanupJob = value;
    else if (arg === '--run') options.run = value;
    else if (arg === '--include') options.includePaths.push(validateIncludePath(value));
    else throw new Error(`Unknown argument: ${arg}`);
    index += 1;
  }
  validateSshHost(options.host);
  validateRemoteRoot(options.remoteRoot);
  if (options.job) validateJobName(options.job);
  if (options.cleanupJob) {
    validateJobName(options.cleanupJob);
    if (options.job || options.run || options.includePaths.length > 0) {
      throw new Error('--cleanup-job cannot be combined with --job, --run or --include');
    }
  }
  return options;
}

export function syncRemote(options, deps = {}) {
  const host = validateSshHost(options.host);
  const remoteRoot = validateRemoteRoot(options.remoteRoot);
  if (options.job) validateJobName(options.job);
  const root = path.resolve(options.localRoot);
  const snapshot = collectSnapshotFiles(root, { includePaths: options.includePaths || [] });
  const jobId = options.job || generateJobId(snapshot.digest);
  validateJobName(jobId);
  const archive = (deps.createSnapshotArchive || createSnapshotArchive)(root, snapshot.files);
  verifySnapshotUnchanged(root, snapshot.entries);
  const rootExpr = remoteRootExpression(remoteRoot);
  const jobExpr = `${rootExpr}/jobs/${jobId}`;
  const nonce = crypto.randomBytes(6).toString('hex');
  const incomingExpr = `${rootExpr}/.incoming/${jobId}-${nonce}.tgz`;
  const manifestExpr = `${rootExpr}/.incoming/${jobId}-${nonce}.files.json`;
  const cacheExpr = `${rootExpr}/caches`;
  executeSsh(
    host,
    `set -eu; umask 077; mkdir -p ${rootExpr}/jobs ${rootExpr}/.incoming ${cacheExpr}/cargo-target ${cacheExpr}/npm ${rootExpr}/locks; cat > ${incomingExpr}`,
    { input: archive.buffer },
    deps
  );
  const metadata = {
    schemaVersion: 2,
    snapshotDigest: snapshot.digest,
    archiveSha256: archive.sha256,
    fileCount: snapshot.fileCount,
    coreInputFileCount: snapshot.requiredCoreInputs.length,
    coreInputPolicyVersion: CORE_INPUT_POLICY_VERSION,
    commit: snapshot.commit,
    dirty: snapshot.dirty,
    jobId,
  };
  const manifest = {
    schemaVersion: 1,
    snapshotDigest: snapshot.digest,
    fileCount: snapshot.fileCount,
    entries: snapshot.entries,
  };
  executeSsh(host, `set -eu; umask 077; cat > ${manifestExpr}`, { input: `${JSON.stringify(manifest)}\n` }, deps);
  const initialState = options.run ? 'queued' : 'idle';
  const verifyAndExtract = [
    'set -eu',
    `incoming=${incomingExpr}`,
    `manifest=${manifestExpr}`,
    `job=${jobExpr}`,
    `actual="$(sha256sum "$incoming" | awk '{print $1}')"`,
    `[ "$actual" = ${shellQuote(archive.sha256)} ] || { rm -f "$incoming" "$manifest"; echo "snapshot archive checksum mismatch: expected ${archive.sha256} got $actual" >&2; exit 1; }`,
    `if ! mkdir "$job" 2>/dev/null; then rm -f "$incoming" "$manifest"; echo "job already exists: $job" >&2; exit 1; fi`,
    'if ! tar -xzf "$incoming" -C "$job"; then rm -rf -- "$job"; rm -f "$incoming" "$manifest"; exit 1; fi',
    `if ! node -e ${shellQuote(REMOTE_VERIFY_SCRIPT)} "$job" "$manifest"; then rm -rf -- "$job"; rm -f "$incoming" "$manifest"; exit 1; fi`,
    'rm -f "$incoming" "$manifest"',
    `printf '%s\\n' ${shellQuote(initialState)} > "$job/.rk-state"`,
    `printf '%s\\n' ${shellQuote(JSON.stringify(metadata))} > "$job/.rk-snapshot.json"`,
    `echo "Synced snapshot ${snapshot.digest} (${snapshot.fileCount} files, commit ${snapshot.commit || 'none'}${snapshot.dirty ? ' dirty' : ''}) to $job"`,
  ].join('; ');
  executeSsh(host, verifyAndExtract, {}, deps);
  let runStatus = 0;
  if (options.run) {
    const jobLockExpr = jobLockExpression(rootExpr, jobId);
    const command = buildRemoteRunCommand(options.run, { rootExpr, cacheExpr, jobExpr, jobLockExpr });
    const runRemote =
      deps.runCommand ||
      ((runHost, runCommand) =>
        spawnSync(
          'ssh',
          ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', runHost, runCommand],
          { stdio: 'inherit' }
        ));
    const result = runRemote(host, command);
    runStatus = result.status ?? 1;
  }
  return {
    ...snapshot,
    jobId,
    remoteRoot,
    remoteJobPath: `${remoteRoot}/jobs/${jobId}`,
    archiveSha256: archive.sha256,
    metadata,
    status: runStatus,
    jobExpr,
  };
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
    if (options.cleanupJob) {
      const result = cleanupRemoteJob(options);
      if (result?.stdout) process.stdout.write(result.stdout);
      process.exit(0);
    }
    const result = syncRemote(options);
    console.log(`Synced snapshot ${result.digest} to $HOME/${result.remoteJobPath}`);
    process.exit(result.status || 0);
  } catch (error) {
    console.error(`Remote sync failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
