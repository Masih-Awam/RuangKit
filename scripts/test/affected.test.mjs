import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadCargoGraph, loadTsGraph } from '../lib/project-graph.mjs';
import {
  changedPathsFromGit,
  parseDiffNameStatus,
  planAffected,
} from '../affected.mjs';

const root = process.cwd();
const cargoGraph = loadCargoGraph(root);
const tsGraph = loadTsGraph(root);

function plan(paths) {
  return planAffected({ changedPaths: paths, cargoGraph, tsGraph, root });
}

test('dashboard edit selects only web tasks plus contracts prerequisite', () => {
  const result = plan(['apps/web/src/features/dashboard/DashboardView.tsx']);
  assert.equal(result.full, false);
  assert.deepEqual(result.tasks, ['contracts:build', 'web:lint', 'web:test', 'web:build']);
  assert.ok(result.tasks.every((task) => !task.startsWith('cargo:') && !task.startsWith('server:')));
});

test('backend auth edit selects server tasks without web, Vite, or Cargo', () => {
  const result = plan(['apps/server/src/features/auth/AuthUseCases.ts']);
  assert.equal(result.full, false);
  assert.deepEqual(result.tasks, ['contracts:build', 'server:lint', 'server:test', 'server:build']);
  assert.ok(result.tasks.every((task) => !task.startsWith('web:') && !task.startsWith('cargo:') && task !== 'integration:test'));
});

test('shared contracts change selects both consumers and integration contract check', () => {
  const result = plan(['packages/contracts/src/iot.ts']);
  assert.equal(result.full, false);
  assert.ok(result.tasks.includes('contracts:test'));
  assert.ok(result.tasks.includes('web:test'));
  assert.ok(result.tasks.includes('server:test'));
  assert.ok(result.tasks.includes('integration:test'));
  assert.ok(result.tasks.every((task) => !task.startsWith('cargo:')));
});

test('Tuya Local edit selects crate tasks and root runtime dependent only', () => {
  const result = plan(['ruangkit-core/crates/rk-adapter-tuya-local/src/tuya.rs']);
  assert.ok(result.tasks.includes('cargo:check:rk-adapter-tuya-local'));
  assert.ok(result.tasks.includes('cargo:test:rk-adapter-tuya-local'));
  assert.ok(result.tasks.includes('cargo:check:ruangkit-core'));
  assert.ok(result.tasks.includes('integration:test'));
  assert.ok(!result.tasks.includes('cargo:test:rk-adapter-tuya-cloud'));
  assert.ok(!result.tasks.includes('web:test'));
});

test('domain change selects every real transitive Rust dependent in dependency order', () => {
  const result = plan(['ruangkit-core/crates/rk-domain/src/domain.rs']);
  const required = [
    'cargo:check:rk-domain',
    'cargo:check:rk-storage',
    'cargo:check:rk-application',
    'cargo:check:rk-integration-ha',
    'cargo:check:rk-integration-northbound',
    'cargo:check:ruangkit-core',
  ];
  for (const task of required) assert.ok(result.tasks.includes(task), task);
  assert.ok(result.tasks.indexOf('cargo:check:rk-domain') < result.tasks.indexOf('cargo:check:rk-storage'));
  assert.ok(result.tasks.indexOf('cargo:check:rk-storage') < result.tasks.indexOf('cargo:check:rk-integration-northbound'));
  assert.ok(result.tasks.indexOf('cargo:check:rk-integration-northbound') < result.tasks.indexOf('cargo:check:ruangkit-core'));
  assert.ok(!result.tasks.includes('cargo:test:rk-adapter-tuya-local'));
});

test('root config, unknown path, lockfile, and rename to unknown path select conservative full verification', () => {
  for (const changed of [
    ['package-lock.json'],
    ['mystery/unknown.file'],
    ['apps/web/src/features/dashboard/DashboardView.tsx', 'mystery/moved.ts'],
  ]) {
    const result = plan(changed);
    assert.equal(result.full, true, changed.join(','));
    assert.ok(result.tasks.includes('repo:lines'));
    assert.ok(result.tasks.includes('web:test'));
    assert.ok(result.tasks.includes('server:test'));
    assert.ok(result.tasks.includes('cargo:test:ruangkit-core'));
  }
});

test('documentation-only changes select no tasks', () => {
  for (const changed of [['docs/modular-architecture.md'], ['README.md'], ['docs/a.md', 'ruangkit-core/README.md']]) {
    const result = plan(changed);
    assert.equal(result.docsOnly, true);
    assert.equal(result.full, false);
    assert.deepEqual(result.tasks, []);
  }
});

test('diff parser includes both sides of renames and handles deletions', () => {
  assert.deepEqual(
    parseDiffNameStatus('R100\told/path.ts\tnew/path.ts\nD\tdeleted/file.ts\nM\tmodified/file.ts\n'),
    ['old/path.ts', 'new/path.ts', 'deleted/file.ts', 'modified/file.ts']
  );
});

test('local mode reads staged, unstaged, renamed, and untracked changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-affected-git-'));
  try {
    const git = (...args) =>
      spawnSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(git('init', '-q').status, 0);
    assert.equal(git('config', 'user.email', 'test@example.invalid').status, 0);
    assert.equal(git('config', 'user.name', 'Test').status, 0);
    fs.writeFileSync(path.join(dir, 'tracked.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(dir, 'renamed.ts'), 'export const b = 2;\n');
    assert.equal(git('add', '.').status, 0);
    assert.equal(git('commit', '-qm', 'init').status, 0);
    fs.writeFileSync(path.join(dir, 'tracked.ts'), 'export const a = 2;\n');
    fs.renameSync(path.join(dir, 'renamed.ts'), path.join(dir, 'moved.ts'));
    fs.writeFileSync(path.join(dir, 'untracked.ts'), 'export const c = 3;\n');
    const result = changedPathsFromGit({ root: dir, local: true });
    assert.equal(result.conservativeReason, null);
    for (const expected of ['tracked.ts', 'moved.ts', 'renamed.ts', 'untracked.ts']) {
      assert.ok(result.paths.includes(expected), `${expected} in ${result.paths.join(',')}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('invalid base/head refs fail clearly', () => {
  const result = spawnSync(
    process.execPath,
    ['scripts/affected.mjs', '--base', 'does-not-exist-ref', '--head', 'HEAD', '--dry-run'],
    { cwd: root, encoding: 'utf8' }
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /Affected planner failed|rev-parse|unknown revision/i);
});
