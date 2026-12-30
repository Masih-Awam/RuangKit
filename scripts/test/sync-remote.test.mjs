import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  buildRemoteRunCommand,
  cleanupRemoteJob,
  collectSnapshotFiles,
  createSnapshotArchive,
  isApprovedSnapshotFile,
  parseSyncArgs,
  syncRemote,
  verifySnapshotUnchanged,
} from '../sync-remote.mjs';

const syncRemoteModuleUrl = pathToFileURL(
  path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'sync-remote.mjs')
).href;

function makeGitRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-sync-'));
  const write = (relative, content) => {
    const absolute = path.join(root, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
  };
  const git = (...args) =>
    spawnSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(git('init', '-q').status, 0);
  assert.equal(git('config', 'user.email', 'test@example.invalid').status, 0);
  assert.equal(git('config', 'user.name', 'Test').status, 0);
  for (const [relative, content] of Object.entries({
    'package.json': '{"name":"fixture"}\n',
    'apps/web/src/keep.ts': 'export const keep = 1;\n',
    'apps/web/src/rename-old.ts': 'export const renamed = 1;\n',
    'apps/web/src/delete.ts': 'export const removed = 1;\n',
    '.env.example': 'EXAMPLE=1\n',
    'scripts/tool.mjs': 'export const tool = 1;\n',
    'docs/modular-architecture.md': '# doc\n',
    'docs/integrations/node-red-flow.json': '[{"id":"flow"}]\n',
    'ruangkit-core/Cargo.toml': '[workspace]\nmembers = []\n\n[package]\nname = "ruangkit-core"\nversion = "1.3.0"\n',
    'ruangkit-core/Cargo.lock': 'version = 4\n',
    'ruangkit-core/src/lib.rs': 'pub fn lib() {}\n',
    'ruangkit-core/vendor/rumqttc/tests/certs/broker.example.key': 'harmless fixture key marker\n',
    'ruangkit-core/vendor/rumqttc/tests/certs/broker.example.crt': 'harmless fixture certificate marker\n',
    'src/components/Legacy.tsx': 'export const Legacy = 1;\n',
    'server/application/Legacy.ts': 'export const legacy = 1;\n',
    'server.ts': 'export const entry = 1;\n',
    'vite.config.ts': 'export default {};\n',
  })) {
    write(relative, content);
  }
  assert.equal(git('add', '.').status, 0);
  assert.equal(git('commit', '-qm', 'init').status, 0);
  return { root, write, git };
}

function localSsh(home) {
  return (host, command, options = {}) => {
    const spawnOptions = {
      cwd: home,
      env: { ...process.env, HOME: home },
      input:
        options.input === undefined
          ? undefined
          : Buffer.isBuffer(options.input)
            ? options.input
            : Buffer.from(String(options.input), 'utf8'),
      maxBuffer: 64 * 1024 * 1024,
    };
    if (options.input === undefined) spawnOptions.encoding = 'utf8';
    const result = spawnSync('bash', ['-c', command], spawnOptions);
    if (result.error) throw new Error(result.error.message);
    const stdout = Buffer.isBuffer(result.stdout) ? result.stdout.toString('utf8') : result.stdout;
    const stderr = Buffer.isBuffer(result.stderr) ? result.stderr.toString('utf8') : result.stderr;
    if (result.status !== 0) {
      throw new Error(`remote command failed (${result.status}): ${`${stderr || ''}\n${stdout || ''}`.trim()}`);
    }
    return { status: result.status, stdout, stderr };
  };
}
function localRunCommand(home) {
  return (host, command) =>
    spawnSync('bash', ['-c', command], {
      cwd: home,
      env: { ...process.env, HOME: home },
      stdio: 'ignore',
    });
}

function writeSyncChildScript(dir) {
  const scriptPath = path.join(dir, 'sync-child.mjs');
  fs.writeFileSync(
    scriptPath,
    `import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { syncRemote } from ${JSON.stringify(syncRemoteModuleUrl)};
const home = process.env.RK_TEST_HOME;
const barrier = process.env.RK_TEST_BARRIER || '';
const id = process.env.RK_TEST_CHILD_ID || '';
function runLocal(command, input) {
  const opts = {
    cwd: home,
    env: { ...process.env, HOME: home },
    input: input === undefined ? undefined : (Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8')),
    maxBuffer: 64 * 1024 * 1024,
  };
  if (input === undefined) opts.encoding = 'utf8';
  const result = spawnSync('bash', ['-c', command], opts);
  if (result.error) throw result.error;
  const stdout = Buffer.isBuffer(result.stdout) ? result.stdout.toString('utf8') : result.stdout || '';
  const stderr = Buffer.isBuffer(result.stderr) ? result.stderr.toString('utf8') : result.stderr || '';
  if (result.status !== 0) throw new Error(\`remote command failed (\${result.status}): \${stderr}\n\${stdout}\`.trim());
  return { status: result.status, stdout, stderr };
}
const ssh = (host, command, options = {}) => {
  if (barrier && command.includes('sha256sum')) {
    fs.mkdirSync(barrier, { recursive: true });
    fs.writeFileSync(path.join(barrier, id + '.ready'), '');
    const until = Date.now() + 8000;
    while (Date.now() < until) {
      if (fs.readdirSync(barrier).filter((f) => f.endsWith('.ready')).length >= 2) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  return runLocal(command, options.input);
};
const runCommand = (host, command) => spawnSync('bash', ['-c', command], {
  cwd: home,
  env: { ...process.env, HOME: home },
  stdio: 'ignore',
});
const options = JSON.parse(process.env.RK_TEST_OPTIONS);
try {
  const result = syncRemote(
    { ...options, host: 'sandbox', remoteRoot: 'rk-test', localRoot: process.env.RK_TEST_REPO },
    { ssh, runCommand }
  );
  process.exit(result.status || 0);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
`
  );
  return scriptPath;
}

function waitForChild(child) {
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  return new Promise((resolve) => {
    child.on('close', (code) => resolve({ code, stderr }));
  });
}

async function waitFor(predicate, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for fixture condition');
}

test('snapshot approval deny secrets/data/generated and allows source/public contracts', () => {
  for (const denied of [
    '.env', '.env.local', '.env.production', 'apps/server/credentials.json',
    'apps/server/service-account.json', 'apps/web/private.key', 'apps/web/cert.crt',
    'apps/web/database.db', 'apps/web/db.sqlite', 'node_modules/pkg/index.js',
    'ruangkit-core/target/debug/file.rs', 'apps/web/dist/assets/app.js',
    'scripts/secrets.txt', 'apps/server/notes.txt',
  ]) {
    assert.equal(isApprovedSnapshotFile(denied), false, denied);
  }
  for (const allowed of [
    '.env.example', 'package.json', 'apps/web/src/main.tsx',
    'apps/web/test/app/App.test.tsx', 'packages/contracts/src/standards.ts',
    'scripts/check-boundaries.mjs', 'docs/modular-architecture.md',
    'docs/integrations/node-red-flow.json',
    'ruangkit-core/crates/rk-domain/src/domain.rs',
    'ruangkit-core/crates/rk-domain/Cargo.toml',
    'ruangkit-core/src/runtime/sessions.rs',
    'ruangkit-core/vendor/rumqttc/src/lib.rs',
  ]) {
    assert.equal(isApprovedSnapshotFile(allowed), true, allowed);
  }
  assert.equal(isApprovedSnapshotFile('ruangkit-core/src/secret_store.rs'), true);
});

test('snapshot collection is tracked-only by default, reports omitted untracked, and includes explicit approved new paths', () => {
  const { root, write, git } = makeGitRepo();
  try {
    assert.equal(git('mv', 'apps/web/src/rename-old.ts', 'apps/web/src/rename-new.ts').status, 0);
    fs.rmSync(path.join(root, 'apps/web/src/delete.ts'));
    write('apps/web/src/new.ts', 'export const added = 1;\n');
    for (const [relative, content] of Object.entries({
      '.env.local': 'LOCAL_SECRET=not-real\n',
      'apps/server/credentials.json': '{"notReal":true}\n',
      'apps/server/service-account.json': '{"notReal":true}\n',
      'apps/web/private.pem': 'harmless placeholder\n',
      'apps/web/private.key': 'harmless placeholder\n',
      'apps/server/data.db': 'not a real database\n',
      'apps/server/notes.txt': 'outside source allowlist\n',
      'ruangkit-core/contracts/fixtures/new-fixture.json': '{"fixture":true}\n',
    })) {
      write(relative, content);
    }
    const snapshot = collectSnapshotFiles(root);
    assert.ok(snapshot.files.includes('apps/web/src/keep.ts'));
    assert.ok(snapshot.files.includes('apps/web/src/rename-new.ts'));
    assert.ok(!snapshot.files.includes('apps/web/src/new.ts'));
    assert.ok(!snapshot.files.includes('ruangkit-core/contracts/fixtures/new-fixture.json'));
    assert.ok(!snapshot.files.includes('apps/web/src/rename-old.ts'));
    assert.ok(!snapshot.files.includes('apps/web/src/delete.ts'));
    assert.ok(snapshot.omitted.some((item) => item.path === 'apps/web/src/new.ts'));
    assert.ok(snapshot.omitted.some((item) => item.path === 'ruangkit-core/contracts/fixtures/new-fixture.json'));
    for (const denied of [
      '.env.local', 'apps/server/credentials.json', 'apps/server/service-account.json',
      'apps/web/private.pem', 'apps/web/private.key', 'apps/server/data.db',
      'apps/server/notes.txt', 'ruangkit-core/vendor/rumqttc/tests/certs/broker.example.key',
      'ruangkit-core/vendor/rumqttc/tests/certs/broker.example.crt',
    ]) {
      assert.ok(!snapshot.files.includes(denied), denied);
    }
    assert.ok(snapshot.rejected.some((item) => item.path === 'ruangkit-core/vendor/rumqttc/tests/certs/broker.example.key'));
    assert.match(snapshot.digest, /^[0-9a-f]{64}$/);
    assert.equal(snapshot.fileCount, snapshot.files.length);

    const included = collectSnapshotFiles(root, {
      includePaths: ['apps/web/src/new.ts', 'ruangkit-core/contracts/fixtures/new-fixture.json'],
    });
    assert.ok(included.files.includes('apps/web/src/new.ts'));
    assert.ok(included.files.includes('ruangkit-core/contracts/fixtures/new-fixture.json'));
    assert.ok(!included.omitted.some((item) => item.path === 'apps/web/src/new.ts'));

    const archive = createSnapshotArchive(root, included.files);
    assert.equal(archive.buffer.subarray(0, 2).toString('hex'), '1f8b');
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-snapshot-list-'));
    try {
      const archivePath = path.join(temp, 'snapshot.tgz');
      fs.writeFileSync(archivePath, archive.buffer);
      const listing = spawnSync('tar', ['-tzf', archivePath], { encoding: 'utf8' });
      assert.equal(listing.status, 0);
      const names = listing.stdout.split('\n').filter(Boolean);
      assert.ok(names.includes('apps/web/src/new.ts'));
      assert.ok(!names.some((name) => name.includes('.env.local') || name.includes('credentials.json')));
      assert.ok(!names.some((name) => name.includes('broker.example.key')));
      const extractDir = path.join(temp, 'extract');
      fs.mkdirSync(extractDir);
      const extracted = spawnSync('tar', ['-xzf', archivePath, '-C', extractDir], { encoding: 'utf8' });
      assert.equal(extracted.status, 0);
      const originalMtime = Math.floor(fs.statSync(path.join(root, 'apps/web/src/keep.ts')).mtimeMs / 1000);
      const extractedMtime = Math.floor(fs.statSync(path.join(extractDir, 'apps/web/src/keep.ts')).mtimeMs / 1000);
      assert.equal(extractedMtime, originalMtime);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('untracked required Core build inputs fail closed unless explicitly included; denied explicit paths fail', () => {
  const { root, write } = makeGitRepo();
  try {
    write('ruangkit-core/src/untracked.rs', 'pub fn extra() {}\n');
    assert.throws(
      () => collectSnapshotFiles(root),
      /Snapshot is missing required Core build inputs .*ruangkit-core\/src\/untracked\.rs/
    );
    const included = collectSnapshotFiles(root, { includePaths: ['ruangkit-core/src/untracked.rs'] });
    assert.ok(included.files.includes('ruangkit-core/src/untracked.rs'));
    write('apps/web/src/private.key', 'harmless fixture marker\n');
    assert.throws(
      () => collectSnapshotFiles(root, { includePaths: ['apps/web/src/private.key'] }),
      /Explicitly included snapshot path is denied by policy/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('symlinks and non-regular snapshot entries are rejected rather than followed', () => {
  const { root, git } = makeGitRepo();
  try {
    fs.symlinkSync('keep.ts', path.join(root, 'apps/web/src/link.ts'));
    assert.equal(git('add', 'apps/web/src/link.ts').status, 0);
    assert.throws(() => collectSnapshotFiles(root), /must not be a symbolic link/);
    fs.rmSync(path.join(root, 'apps/web/src/link.ts'));
    fs.symlinkSync('keep.ts', path.join(root, 'apps/web/src/untracked-link.ts'));
    assert.throws(
      () => collectSnapshotFiles(root, { includePaths: ['apps/web/src/untracked-link.ts'] }),
      /must not be a symbolic link/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('snapshot collection handles a repository with no HEAD history', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-sync-nohead-'));
  try {
    const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(git('init', '-q').status, 0);
    fs.mkdirSync(path.join(root, 'apps/web/src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'apps/web/src/new.ts'), 'export const x = 1;\n');
    fs.mkdirSync(path.join(root, 'ruangkit-core/src'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'ruangkit-core/Cargo.toml'),
      '[workspace]\nmembers = []\n\n[package]\nname = "ruangkit-core"\nversion = "1.3.0"\n'
    );
    fs.writeFileSync(path.join(root, 'ruangkit-core/Cargo.lock'), 'version = 4\n');
    fs.writeFileSync(path.join(root, 'ruangkit-core/src/lib.rs'), 'pub fn lib() {}\n');
    assert.equal(
      git(
        'add',
        'apps/web/src/new.ts',
        'ruangkit-core/Cargo.toml',
        'ruangkit-core/Cargo.lock',
        'ruangkit-core/src/lib.rs'
      ).status,
      0
    );
    const snapshot = collectSnapshotFiles(root);
    assert.ok(snapshot.files.includes('apps/web/src/new.ts'));
    assert.ok(snapshot.files.includes('ruangkit-core/src/lib.rs'));
    assert.equal(snapshot.commit, null);
    assert.equal(snapshot.dirty, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('overlapping jobs are preserved, existing jobs are not overwritten, and cleanup is explicitly scoped', () => {
  const { root, git } = makeGitRepo();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-sync-home-'));
  try {
    const ssh = localSsh(home);
    const first = syncRemote({ host: 'sandbox', remoteRoot: 'rk-test', localRoot: root, job: 'job-one' }, { ssh });
    assert.equal(first.jobId, 'job-one');
    const jobOneDir = path.join(home, 'rk-test/jobs/job-one');
    assert.ok(fs.existsSync(path.join(jobOneDir, '.rk-snapshot.json')));
    assert.equal(fs.readFileSync(path.join(jobOneDir, '.rk-state'), 'utf8').trim(), 'idle');
    const firstMetadata = fs.readFileSync(path.join(jobOneDir, '.rk-snapshot.json'), 'utf8');

    syncRemote({ host: 'sandbox', remoteRoot: 'rk-test', localRoot: root, job: 'job-two' }, { ssh });
    assert.ok(fs.existsSync(path.join(home, 'rk-test/jobs/job-two/.rk-snapshot.json')));
    assert.ok(fs.existsSync(jobOneDir));
    assert.equal(fs.readFileSync(path.join(jobOneDir, '.rk-snapshot.json'), 'utf8'), firstMetadata);

    assert.throws(
      () => syncRemote({ host: 'sandbox', remoteRoot: 'rk-test', localRoot: root, job: 'job-one' }, { ssh }),
      /job already exists/
    );
    assert.equal(fs.readFileSync(path.join(jobOneDir, '.rk-snapshot.json'), 'utf8'), firstMetadata);

    const autoA = syncRemote({ host: 'sandbox', remoteRoot: 'rk-test', localRoot: root }, { ssh });
    const autoB = syncRemote({ host: 'sandbox', remoteRoot: 'rk-test', localRoot: root }, { ssh });
    assert.notEqual(autoA.jobId, autoB.jobId);
    assert.ok(fs.existsSync(path.join(home, 'rk-test/jobs', autoA.jobId)));
    assert.ok(fs.existsSync(path.join(home, 'rk-test/jobs', autoB.jobId)));

    cleanupRemoteJob({ host: 'sandbox', remoteRoot: 'rk-test', job: 'job-one' }, { ssh });
    assert.equal(fs.existsSync(jobOneDir), false);
    assert.ok(fs.existsSync(path.join(home, 'rk-test/jobs/job-two/.rk-snapshot.json')));
    assert.ok(fs.existsSync(path.join(home, 'rk-test/jobs', autoA.jobId)));
    assert.ok(fs.existsSync(path.join(home, 'rk-test/caches/cargo-target')));
    assert.ok(fs.existsSync(path.join(home, 'rk-test/caches/npm')));
    const runCommand = buildRemoteRunCommand('echo hi', {
      rootExpr: '"$HOME"/\'rk-test\'',
      cacheExpr: '"$HOME"/\'rk-test\'/caches',
      jobExpr: '"$HOME"/\'rk-test\'/jobs/job-two',
      jobLockExpr: '"$HOME"/\'rk-test\'/locks/job-job-two.lock',
    });
    assert.match(runCommand, /flock -x 9/);
    assert.match(runCommand, /flock -x 8/);
    assert.match(runCommand, /CARGO_TARGET_DIR=/);
    assert.match(runCommand, /npm_config_cache=/);
    assert.match(runCommand, /printf 'running/);
    assert.match(runCommand, /completed/);
    assert.throws(
      () => cleanupRemoteJob({ host: 'sandbox', remoteRoot: 'rk-test', job: 'job-one' }, { ssh }),
      /Refusing to remove job without snapshot metadata/
    );
    assert.throws(
      () => cleanupRemoteJob({ host: 'sandbox', remoteRoot: 'rk-test', job: '../escape' }, { ssh }),
      /Invalid job name/
    );
    assert.equal(git('status', '--porcelain').status, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('local source mutation during snapshot preparation and post-extraction file mismatches fail closed', () => {
  const { root } = makeGitRepo();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-sync-home-'));
  try {
    const ssh = localSsh(home);
    assert.throws(
      () =>
        syncRemote(
          { host: 'sandbox', remoteRoot: 'rk-test', localRoot: root, job: 'mutated' },
          {
            ssh,
            createSnapshotArchive: (sourceRoot, files) => {
              const archive = createSnapshotArchive(sourceRoot, files);
              fs.appendFileSync(path.join(sourceRoot, 'apps/web/src/keep.ts'), '// changed during snapshot\n');
              return archive;
            },
          }
        ),
      /Local snapshot source changed during snapshot preparation/
    );
    assert.equal(fs.existsSync(path.join(home, 'rk-test/jobs/mutated')), false);

    const badManifestSsh = (host, command, options = {}) => {
      if (command.includes('.files.json') && options.input) {
        const manifest = JSON.parse(String(options.input));
        manifest.entries[0].sha256 = '0'.repeat(64);
        return ssh(host, command, { ...options, input: JSON.stringify(manifest) });
      }
      return ssh(host, command, options);
    };
    assert.throws(
      () => syncRemote({ host: 'sandbox', remoteRoot: 'rk-test', localRoot: root, job: 'bad-manifest' }, { ssh: badManifestSsh }),
      /snapshot file digest mismatch/
    );
    assert.equal(fs.existsSync(path.join(home, 'rk-test/jobs/bad-manifest')), false);

    const snapshot = collectSnapshotFiles(root);
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-verify-unchanged-'));
    try {
      const entry = snapshot.entries.find((item) => item.path === 'apps/web/src/keep.ts');
      fs.appendFileSync(path.join(root, entry.path), '// mutated after collect\n');
      assert.throws(() => verifySnapshotUnchanged(root, snapshot.entries), /changed during snapshot preparation/);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('cleanup refuses active jobs until the run completes, then removes completed and failed jobs', async () => {
  const { root } = makeGitRepo();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-sync-home-'));
  const ssh = localSsh(home);
  try {
    const childScript = writeSyncChildScript(home);
    const child = spawn(process.execPath, [childScript], {
      env: {
        ...process.env,
        RK_TEST_HOME: home,
        RK_TEST_REPO: root,
        RK_TEST_OPTIONS: JSON.stringify({
          job: 'active-job',
          run: 'touch started; while [ ! -f release ]; do sleep 0.05; done',
        }),
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const completion = waitForChild(child);
    const jobDir = path.join(home, 'rk-test/jobs/active-job');
    await waitFor(
      () =>
        fs.existsSync(path.join(jobDir, 'started')) &&
        fs.existsSync(path.join(jobDir, '.rk-state')) &&
        fs.readFileSync(path.join(jobDir, '.rk-state'), 'utf8').trim() === 'running'
    );
    assert.throws(
      () => cleanupRemoteJob({ host: 'sandbox', remoteRoot: 'rk-test', job: 'active-job' }, { ssh }),
      /Refusing to remove active job .*state=running/
    );
    assert.ok(fs.existsSync(path.join(jobDir, '.rk-snapshot.json')));
    fs.writeFileSync(path.join(jobDir, 'release'), '');
    const finished = await completion;
    assert.equal(finished.code, 0, finished.stderr);
    assert.equal(fs.readFileSync(path.join(jobDir, '.rk-state'), 'utf8').trim(), 'completed');
    cleanupRemoteJob({ host: 'sandbox', remoteRoot: 'rk-test', job: 'active-job' }, { ssh });
    assert.equal(fs.existsSync(jobDir), false);

    const failed = syncRemote(
      { host: 'sandbox', remoteRoot: 'rk-test', localRoot: root, job: 'failed-job', run: 'exit 7' },
      { ssh, runCommand: localRunCommand(home) }
    );
    assert.equal(failed.status, 7);
    const failedDir = path.join(home, 'rk-test/jobs/failed-job');
    assert.equal(fs.readFileSync(path.join(failedDir, '.rk-state'), 'utf8').trim(), 'completed');
    cleanupRemoteJob({ host: 'sandbox', remoteRoot: 'rk-test', job: 'failed-job' }, { ssh });
    assert.equal(fs.existsSync(failedDir), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('concurrent explicit same-name syncs reserve the job atomically and only one succeeds', async () => {
  const { root } = makeGitRepo();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-sync-home-'));
  const barrier = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-sync-barrier-'));
  try {
    const childScript = writeSyncChildScript(home);
    const startChild = (id) =>
      spawn(process.execPath, [childScript], {
        env: {
          ...process.env,
          RK_TEST_HOME: home,
          RK_TEST_REPO: root,
          RK_TEST_BARRIER: barrier,
          RK_TEST_CHILD_ID: id,
          RK_TEST_OPTIONS: JSON.stringify({ job: 'race-job' }),
        },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    const children = [startChild('a'), startChild('b')];
    const results = await Promise.all(children.map(waitForChild));
    assert.equal(results.filter((item) => item.code === 0).length, 1);
    const losers = results.filter((item) => item.code !== 0);
    assert.equal(losers.length, 1);
    assert.match(losers[0].stderr, /job already exists/);
    const jobDir = path.join(home, 'rk-test/jobs/race-job');
    assert.ok(fs.existsSync(path.join(jobDir, '.rk-snapshot.json')));
    assert.equal(fs.readFileSync(path.join(jobDir, '.rk-state'), 'utf8').trim(), 'idle');
    cleanupRemoteJob({ host: 'sandbox', remoteRoot: 'rk-test', job: 'race-job' }, { ssh: localSsh(home) });
    assert.equal(fs.existsSync(jobDir), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(barrier, { recursive: true, force: true });
  }
});

test('sync arguments and remote paths reject unsafe host, root, job and include values', () => {
  const parsed = parseSyncArgs([
    '--host', 'sandbox',
    '--remote-root', 'rk-issue5',
    '--job', 'job-1',
    '--include', 'apps/web/src/new.ts',
    '--run', 'echo hi',
  ]);
  assert.equal(parsed.host, 'sandbox');
  assert.equal(parsed.remoteRoot, 'rk-issue5');
  assert.equal(parsed.job, 'job-1');
  assert.deepEqual(parsed.includePaths, ['apps/web/src/new.ts']);
  assert.equal(parsed.run, 'echo hi');
  assert.throws(() => parseSyncArgs(['--unknown']), /requires a value|Unknown argument/);
  for (const bad of [
    ['--host', '-oProxyCommand=evil'],
    ['--host', 'bad host'],
    ['--remote-root', '.'],
    ['--remote-root', '..'],
    ['--remote-root', '/tmp/escape'],
    ['--remote-root', 'a/../b'],
    ['--job', '.'],
    ['--job', '..'],
    ['--job', 'a/b'],
    ['--include', '../escape.ts'],
    ['--include', '/abs/path.ts'],
    ['--cleanup-job', '.'],
    ['--cleanup-job', 'ok', '--run', 'echo bad'],
  ]) {
    assert.throws(() => parseSyncArgs(bad), undefined, bad.join(' '));
  }
});
