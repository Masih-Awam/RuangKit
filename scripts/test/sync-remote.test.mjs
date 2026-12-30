import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  collectSnapshotFiles,
  createSnapshotArchive,
  isApprovedSnapshotFile,
  parseSyncArgs,
} from '../sync-remote.mjs';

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
    'ruangkit-core/vendor/rumqttc/tests/certs/broker.example.key': 'harmless fixture key marker\n',
    'ruangkit-core/src/lib.rs': 'pub fn lib() {}\n',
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

test('snapshot collection excludes obsolete renamed/deleted paths and untracked secrets, includes approved new source', () => {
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
    assert.ok(snapshot.files.includes('apps/web/src/new.ts'));
    assert.ok(snapshot.files.includes('ruangkit-core/contracts/fixtures/new-fixture.json'));
    assert.ok(!snapshot.files.includes('apps/web/src/rename-old.ts'));
    assert.ok(!snapshot.files.includes('apps/web/src/delete.ts'));
    for (const denied of [
      '.env.local', 'apps/server/credentials.json', 'apps/server/service-account.json',
      'apps/web/private.pem', 'apps/web/private.key', 'apps/server/data.db',
      'apps/server/notes.txt', 'ruangkit-core/vendor/rumqttc/tests/certs/broker.example.key',
    ]) {
      assert.ok(!snapshot.files.includes(denied), denied);
    }
    assert.ok(snapshot.rejected.some((item) => item.path === '.env.local'));
    assert.ok(snapshot.rejected.some((item) => item.path === 'ruangkit-core/vendor/rumqttc/tests/certs/broker.example.key'));
    assert.match(snapshot.digest, /^[0-9a-f]{64}$/);
    assert.equal(snapshot.fileCount, snapshot.files.length);

    const archive = createSnapshotArchive(root, snapshot.files);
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

test('snapshot collection handles a repository with no HEAD history', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-sync-nohead-'));
  try {
    const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(git('init', '-q').status, 0);
    fs.mkdirSync(path.join(root, 'apps/web/src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'apps/web/src/new.ts'), 'export const x = 1;\n');
    assert.equal(git('add', 'apps/web/src/new.ts').status, 0);
    const snapshot = collectSnapshotFiles(root);
    assert.ok(snapshot.files.includes('apps/web/src/new.ts'));
    assert.equal(snapshot.commit, null);
    assert.equal(snapshot.dirty, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('sync arguments validate host/root/run options without network side effects', () => {
  const parsed = parseSyncArgs(['--host', 'sandbox', '--remote-root', 'rk-issue5', '--run', 'echo hi']);
  assert.equal(parsed.host, 'sandbox');
  assert.equal(parsed.remoteRoot, 'rk-issue5');
  assert.equal(parsed.run, 'echo hi');
  assert.throws(() => parseSyncArgs(['--unknown']), /requires a value|Unknown argument/);
});
