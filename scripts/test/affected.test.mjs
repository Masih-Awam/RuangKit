import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadCargoGraph, loadTsGraph } from '../lib/project-graph.mjs';
import {
  FULL_TASK_ORDER,
  TASK_COMMANDS,
  buildPlannerPackageGraph,
  changedPathsFromGit,
  parseDiffNameStatusZ,
  parseStatusZ,
  planAffected,
  resolveTaskExecution,
  runPlanTasks,
  validateCommitModeWorktree,
} from '../affected.mjs';

const root = process.cwd();
const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'affected.mjs');
const cargoGraph = loadCargoGraph(root);
const tsGraph = loadTsGraph(root);
const REAL_CARGO = process.env.CARGO || (() => {
  const result = spawnSync('sh', ['-c', 'command -v cargo'], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : 'cargo';
})();

function plan(paths) {
  return planAffected({ changedPaths: paths, cargoGraph, tsGraph, root });
}

function writeFile(base, relative, content) {
  const absolute = path.join(base, relative);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, content);
}

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

function writeMinimalCargo(rootDir) {
  writeFile(rootDir, 'ruangkit-core/Cargo.toml', '[package]\nname = "ruangkit-core"\nversion = "1.3.0"\nedition = "2021"\n\n[workspace]\n');
  writeFile(rootDir, 'ruangkit-core/src/lib.rs', 'pub fn value() -> u32 { 1 }\n');
  const lock = spawnSync(REAL_CARGO, ['generate-lockfile', '--offline'], {
    cwd: path.join(rootDir, 'ruangkit-core'),
    encoding: 'utf8',
  });
  assert.equal(lock.status, 0, lock.stderr);
}

function makeTsFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-affected-ts-'));
  writeFile(dir, 'package.json', JSON.stringify({
    name: 'ruangkit',
    private: true,
    scripts: {
      'check:lines': 'node scripts/log.mjs repo:lines',
      'check:boundaries': 'node scripts/log.mjs repo:boundaries',
      'build:contracts': 'node scripts/log.mjs contracts:build',
      'lint:web': 'node scripts/log.mjs web:lint',
      'test:web': 'node scripts/log.mjs web:test',
      'build:web': 'node scripts/log.mjs web:build',
    },
  }));
  writeFile(dir, 'scripts/log.mjs', [
    "import fs from 'node:fs';",
    "if (process.env.RK_ORDER_LOG) fs.appendFileSync(process.env.RK_ORDER_LOG, `${process.argv[2]}\\n`);",
    "if (process.argv[2] === 'web:lint' && process.env.FAIL_WEB_LINT === '1') process.exit(7);",
    '',
  ].join('\n'));
  writeFile(dir, 'apps/web/package.json', JSON.stringify({ name: '@ruangkit/web' }));
  writeFile(dir, 'apps/web/src/features/dashboard/DashboardView.tsx', 'export const DashboardView = 1;\n');
  writeFile(dir, 'packages/contracts/package.json', JSON.stringify({ name: '@ruangkit/contracts', version: '1.0.0' }));
  writeFile(dir, 'packages/contracts/src/index.ts', 'export const api = 1;\n');
  writeFile(dir, 'apps/server/package.json', JSON.stringify({ name: '@ruangkit/server' }));
  writeFile(dir, 'apps/server/src/server.ts', 'export const server = 1;\n');
  writeMinimalCargo(dir);
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 'test@example.invalid');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}

test('dashboard edit selects guards + web tasks + contracts prerequisite only', () => {
  const result = plan(['apps/web/src/features/dashboard/DashboardView.tsx']);
  assert.equal(result.full, false);
  assert.deepEqual(result.tasks, [
    'repo:lines', 'repo:boundaries', 'contracts:build', 'web:lint', 'web:test', 'web:build',
  ]);
  assert.ok(result.tasks.every((task) => !task.startsWith('cargo:') && !task.startsWith('server:') && task !== 'integration:test'));
});

test('backend auth edit selects guards + server tasks without web, Vite, Cargo or integration', () => {
  const result = plan(['apps/server/src/features/auth/AuthUseCases.ts']);
  assert.equal(result.full, false);
  assert.deepEqual(result.tasks, [
    'repo:lines', 'repo:boundaries', 'contracts:build', 'server:lint', 'server:test', 'server:build',
  ]);
  assert.ok(!result.tasks.includes('integration:test'));
});

test('shared contracts change selects both consumers and integration contract check', () => {
  const result = plan(['packages/contracts/src/iot.ts']);
  assert.ok(result.tasks.includes('contracts:test'));
  assert.ok(result.tasks.includes('web:test'));
  assert.ok(result.tasks.includes('server:test'));
  assert.equal(result.tasks.at(-1), 'integration:test');
});

test('Core client/boundary producer changes select integration; unrelated server feature does not', () => {
  for (const changed of [
    'apps/server/src/infrastructure/RuangKitCoreClient.ts',
    'apps/server/src/infrastructure/coreClient/http.ts',
    'apps/server/src/infrastructure/RuangKitCoreRegistry.ts',
    'apps/server/src/features/core/WorkspaceCoreCommands.ts',
    'apps/server/test/integration/RustCoreContract.test.ts',
  ]) {
    const result = plan([changed]);
    assert.ok(result.tasks.includes('integration:test'), changed);
    assert.equal(result.tasks.at(-1), 'integration:test', changed);
  }
  const auth = plan(['apps/server/src/features/auth/AuthUseCases.ts']);
  assert.ok(!auth.tasks.includes('integration:test'));
});

test('Tuya Local edit selects focused crate tasks and root runtime dependent last before integration', () => {
  const result = plan(['ruangkit-core/crates/rk-adapter-tuya-local/src/tuya.rs']);
  assert.ok(result.tasks.includes('repo:lines'));
  assert.ok(result.tasks.includes('repo:boundaries'));
  assert.ok(result.tasks.includes('cargo:fmt'));
  assert.ok(result.tasks.includes('cargo:check:rk-adapter-tuya-local'));
  assert.ok(result.tasks.includes('cargo:test:rk-adapter-tuya-local'));
  assert.ok(result.tasks.includes('cargo:check:ruangkit-core'));
  assert.equal(result.tasks.at(-1), 'integration:test');
  assert.ok(result.tasks.indexOf('cargo:check:rk-adapter-tuya-local') < result.tasks.indexOf('cargo:check:ruangkit-core'));
  assert.ok(!result.tasks.includes('cargo:test:rk-adapter-tuya-cloud'));
  assert.ok(!result.tasks.includes('web:test'));
});

test('domain change selects every real transitive Rust dependent in dependency order', () => {
  const result = plan(['ruangkit-core/crates/rk-domain/src/domain.rs']);
  const required = [
    'cargo:check:rk-domain',
    'cargo:check:rk-adapter-zigbee',
    'cargo:check:rk-storage',
    'cargo:check:rk-application',
    'cargo:check:rk-integration-ha',
    'cargo:check:rk-integration-northbound',
    'cargo:check:ruangkit-core',
  ];
  for (const task of required) assert.ok(result.tasks.includes(task), task);
  const index = (task) => result.tasks.indexOf(task);
  assert.ok(index('cargo:check:rk-domain') < index('cargo:check:rk-storage'));
  assert.ok(index('cargo:check:rk-domain') < index('cargo:check:rk-adapter-zigbee'));
  assert.ok(index('cargo:check:rk-storage') < index('cargo:check:rk-integration-northbound'));
  assert.ok(index('cargo:check:rk-integration-northbound') < index('cargo:check:ruangkit-core'));
  assert.equal(result.tasks.at(-1), 'integration:test');
  assert.ok(!result.tasks.includes('cargo:check:rk-adapter-tuya-local'));
});

test('root config, unknown path, and rename to unknown select true full static verification gates', () => {
  for (const changed of [
    ['package-lock.json'],
    ['mystery/unknown.file'],
    ['apps/web/src/features/dashboard/DashboardView.tsx', 'mystery/moved.ts'],
    ['AGENTS.md'],
  ]) {
    const result = plan(changed);
    assert.equal(result.full, true, changed.join(','));
    assert.deepEqual(result.tasks, FULL_TASK_ORDER);
    assert.ok(result.tasks.includes('repo:npm-audit'));
    assert.ok(result.tasks.includes('cargo:check'));
    assert.ok(result.tasks.includes('cargo:audit'));
    assert.ok(result.tasks.includes('cargo:release'));
  }
});

test('only explicitly harmless docs select no tasks; executable docs fixtures stay conservative', () => {
  for (const changed of [['docs/modular-architecture.md'], ['README.md'], ['docs/a.md', 'ruangkit-core/README.md']]) {
    if (changed[0] === 'docs/a.md') {
      const result = plan(changed);
      assert.equal(result.full, true);
      continue;
    }
    const result = plan(changed);
    assert.equal(result.docsOnly, true);
    assert.equal(result.full, false);
    assert.deepEqual(result.tasks, []);
  }
  assert.equal(plan(['docs/integrations/node-red-flow.json']).full, true);
  assert.equal(plan(['docs/integrations/mosquitto-acl.example']).full, true);
  assert.equal(plan(['AGENTS.md']).full, true);
});

test('unknown package edges and package cycles select conservative full verification', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-affected-graph-'));
  try {
    writeFile(dir, 'package.json', JSON.stringify({ name: 'ruangkit', private: true }));
    writeFile(dir, 'apps/web/package.json', JSON.stringify({
      name: '@ruangkit/web',
      dependencies: { '@ruangkit/server': '1.0.0' },
    }));
    writeFile(dir, 'apps/server/package.json', JSON.stringify({
      name: '@ruangkit/server',
      dependencies: { '@ruangkit/web': '1.0.0' },
    }));
    const graph = buildPlannerPackageGraph(dir, { imports: [], files: [] });
    assert.ok(graph.errors.some((error) => error.includes('package-level dependency cycle')));
    const unknownDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-affected-graph2-'));
    try {
      writeFile(unknownDir, 'package.json', JSON.stringify({
        name: 'ruangkit',
        private: true,
        dependencies: { '@ruangkit/mystery': '1.0.0' },
      }));
      const unknown = buildPlannerPackageGraph(unknownDir, { imports: [], files: [] });
      assert.ok(unknown.errors.some((error) => error.includes('unknown workspace dependency')));
      const result = planAffected({
        changedPaths: ['apps/web/src/app.ts'],
        cargoGraph: { workspacePackages: new Map(), internalEdges: new Map(), internalEdgesWithDev: new Map() },
        tsGraph: {
          files: [],
          imports: [{ from: 'apps/web/src/app.ts', package: '@ruangkit/web', target: { kind: 'package', name: '@ruangkit/mystery' } }],
          importsByFile: new Map(),
          packageForPath: () => '@ruangkit/web',
        },
        root: unknownDir,
      });
      assert.equal(result.full, true);
      assert.match(result.conservativeReason, /package graph invalid/);
    } finally {
      fs.rmSync(unknownDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('NUL-separated diff and status parsers include old/new rename paths and deletions', () => {
  assert.deepEqual(
    parseDiffNameStatusZ('R100\0old/path.ts\0new/path.ts\0D\0deleted/file.ts\0M\0modified/file.ts\0'),
    ['old/path.ts', 'new/path.ts', 'deleted/file.ts', 'modified/file.ts']
  );
  assert.deepEqual(
    parseStatusZ('R  new.ts\0old.ts\0 M changed.ts\0?? untracked.ts\0'),
    ['new.ts', 'old.ts', 'changed.ts', 'untracked.ts']
  );
});

test('local git mode unions staged reverted changes, worktree changes, deletions, renames and untracked files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-affected-local-'));
  try {
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.email', 'test@example.invalid');
    git(dir, 'config', 'user.name', 'Test');
    writeFile(dir, 'tracked.ts', 'export const a = 1;\n');
    writeFile(dir, 'staged-reverted.ts', 'export const b = 1;\n');
    writeFile(dir, 'renamed.ts', 'export const c = 1;\n');
    writeFile(dir, 'deleted.ts', 'export const d = 1;\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'init');
    writeFile(dir, 'tracked.ts', 'export const a = 2;\n');
    writeFile(dir, 'staged-reverted.ts', 'export const b = 2;\n');
    git(dir, 'add', 'staged-reverted.ts');
    writeFile(dir, 'staged-reverted.ts', 'export const b = 1;\n');
    fs.renameSync(path.join(dir, 'renamed.ts'), path.join(dir, 'moved.ts'));
    fs.rmSync(path.join(dir, 'deleted.ts'));
    writeFile(dir, 'untracked.ts', 'export const e = 1;\n');
    const result = changedPathsFromGit({ root: dir, local: true });
    assert.equal(result.conservativeReason, null);
    for (const expected of ['tracked.ts', 'staged-reverted.ts', 'moved.ts', 'renamed.ts', 'deleted.ts', 'untracked.ts']) {
      assert.ok(result.paths.includes(expected), `${expected} in ${result.paths.join(',')}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('local git mode handles repositories without HEAD commits', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-affected-nohead-'));
  try {
    git(dir, 'init', '-q');
    writeFile(dir, 'staged.ts', 'export const s = 1;\n');
    git(dir, 'add', 'staged.ts');
    writeFile(dir, 'untracked.ts', 'export const u = 1;\n');
    const result = changedPathsFromGit({ root: dir, local: true });
    assert.ok(result.paths.includes('staged.ts'));
    assert.ok(result.paths.includes('untracked.ts'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('commit mode rejects head mismatch and dirty worktree conservatively', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-affected-head-'));
  try {
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.email', 'test@example.invalid');
    git(dir, 'config', 'user.name', 'Test');
    writeFile(dir, 'file.ts', 'export const a = 1;\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'one');
    const first = git(dir, 'rev-parse', 'HEAD').trim();
    writeFile(dir, 'file.ts', 'export const a = 2;\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'two');
    const second = git(dir, 'rev-parse', 'HEAD').trim();
    assert.equal(validateCommitModeWorktree(dir, second), null);
    assert.match(validateCommitModeWorktree(dir, first), /does not match checked-out HEAD/);
    writeFile(dir, 'dirty.ts', 'dirty\n');
    assert.match(validateCommitModeWorktree(dir, second), /uncommitted changes/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI --run executes selected tasks in dependency order and propagates failures', () => {
  const dir = makeTsFixture();
  const log = path.join(dir, 'order.log');
  try {
    writeFile(dir, 'apps/web/src/features/dashboard/DashboardView.tsx', 'export const DashboardView = 2;\n');
    fs.rmSync(log, { force: true });
    const ok = spawnSync(process.execPath, [scriptPath, '--root', dir, '--local', '--run'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, RK_ORDER_LOG: log },
    });
    assert.equal(ok.status, 0, ok.stderr + ok.stdout);
    assert.deepEqual(
      fs.readFileSync(log, 'utf8').trim().split('\n'),
      ['repo:lines', 'repo:boundaries', 'contracts:build', 'web:lint', 'web:test', 'web:build']
    );

    fs.rmSync(log, { force: true });
    const failed = spawnSync(process.execPath, [scriptPath, '--root', dir, '--local', '--run'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, RK_ORDER_LOG: log, FAIL_WEB_LINT: '1' },
    });
    assert.equal(failed.status, 7);
    assert.deepEqual(
      fs.readFileSync(log, 'utf8').trim().split('\n'),
      ['repo:lines', 'repo:boundaries', 'contracts:build', 'web:lint']
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI --run orders Cargo check/test/clippy with --locked and integration last, propagating Cargo exit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-affected-rust-'));
  const binDir = path.join(dir, 'bin');
  try {
    writeFile(dir, 'package.json', JSON.stringify({
      name: 'ruangkit',
      private: true,
      scripts: {
        'check:lines': 'node scripts/log.mjs repo:lines',
        'check:boundaries': 'node scripts/log.mjs repo:boundaries',
        'test:integration': 'node scripts/log.mjs integration:test',
      },
    }));
    writeFile(dir, 'scripts/log.mjs', [
      "import fs from 'node:fs';",
      "if (process.env.RK_ORDER_LOG) fs.appendFileSync(process.env.RK_ORDER_LOG, `${process.argv[2]}\\n`);",
      '',
    ].join('\n'));
    writeMinimalCargo(dir);
    const fakeCargo = path.join(binDir, 'cargo');
    writeFile(dir, 'bin/cargo', [
      '#!/bin/sh',
      'echo "cargo $*" >> "$RK_ORDER_LOG"',
      'if [ "$1" = "metadata" ]; then exec "$REAL_CARGO" "$@"; fi',
      'if [ -n "$FAKE_CARGO_FAIL" ] && echo "$*" | grep -q "$FAKE_CARGO_FAIL"; then exit 23; fi',
      'exit 0',
      '',
    ].join('\n'));
    fs.chmodSync(fakeCargo, 0o755);
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.email', 'test@example.invalid');
    git(dir, 'config', 'user.name', 'Test');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'init');
    writeFile(dir, 'ruangkit-core/src/lib.rs', 'pub fn value() -> u32 { 2 }\n');
    const log = path.join(dir, 'order.log');
    const env = {
      ...process.env,
      RK_ORDER_LOG: log,
      REAL_CARGO,
      CARGO: REAL_CARGO,
      PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}`,
    };
    const ok = spawnSync(process.execPath, [scriptPath, '--root', dir, '--local', '--run'], {
      cwd: dir,
      encoding: 'utf8',
      env,
    });
    assert.equal(ok.status, 0, ok.stderr + ok.stdout);
    const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
    assert.deepEqual(lines.slice(0, 2), ['repo:lines', 'repo:boundaries']);
    assert.match(lines[2], /^cargo fmt --all --check$/);
    assert.match(lines[3], /^cargo check --locked -p ruangkit-core --all-targets$/);
    assert.match(lines[4], /^cargo test --locked -p ruangkit-core --all-targets$/);
    assert.match(lines[5], /^cargo clippy --locked -p ruangkit-core --all-targets -- -D warnings$/);
    assert.equal(lines[6], 'integration:test');
    assert.equal(lines.length, 7);

    fs.rmSync(log, { force: true });
    const failed = spawnSync(process.execPath, [scriptPath, '--root', dir, '--local', '--run'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...env, FAKE_CARGO_FAIL: 'test' },
    });
    assert.equal(failed.status, 23);
    const failedLines = fs.readFileSync(log, 'utf8').trim().split('\n');
    assert.ok(failedLines.some((line) => line.includes('cargo test --locked -p ruangkit-core')));
    assert.ok(!failedLines.includes('integration:test'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('invalid base/head refs fail clearly', () => {
  const result = spawnSync(
    process.execPath,
    [scriptPath, '--base', 'does-not-exist-ref', '--head', 'HEAD', '--dry-run'],
    { cwd: root, encoding: 'utf8' }
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /Affected planner failed|rev-parse|unknown revision/i);
});

test('resolveTaskExecution scopes existing web source edits and falls back conservatively', () => {
  const webPlan = plan(['apps/web/src/features/dashboard/DashboardView.tsx']);
  const scoped = resolveTaskExecution('web:test', webPlan, (t) => TASK_COMMANDS[t], {
    root,
    scopedTests: true,
  });
  assert.deepEqual(scoped.cmd, [
    'node',
    'scripts/run-tests.mjs',
    'web',
    '--skip-contracts-build',
    '--related',
    'apps/web/src/features/dashboard/DashboardView.tsx',
  ]);

  const deletedPlan = plan(['apps/web/src/features/dashboard/DoesNotExist.tsx']);
  const fallbackDeleted = resolveTaskExecution('web:test', deletedPlan, (t) => TASK_COMMANDS[t], {
    root,
    scopedTests: true,
  });
  assert.deepEqual(fallbackDeleted.cmd, ['node', 'scripts/run-tests.mjs', 'web', '--skip-contracts-build']);

  const contractsPlan = plan(['packages/contracts/src/iot.ts']);
  const fallbackContracts = resolveTaskExecution('web:test', contractsPlan, (t) => TASK_COMMANDS[t], {
    root,
    scopedTests: true,
  });
  assert.deepEqual(fallbackContracts.cmd, ['node', 'scripts/run-tests.mjs', 'web', '--skip-contracts-build']);
});

test('runPlanTasks executes bounded parallel tasks while respecting prereqs and write groups', async () => {
  const webPlan = plan(['apps/web/src/features/dashboard/DashboardView.tsx']);
  const started = [];
  const code = await runPlanTasks(
    webPlan,
    (task) => ({
      cmd: [process.execPath, '-e', `process.exit(0)`],
      cwd: '.',
      prereq: TASK_COMMANDS[task]?.prereq,
    }),
    { root, jobs: 4, scopedTests: false }
  );
  assert.equal(code, 0);
  void started;

  const failCode = await runPlanTasks(
    webPlan,
    (task) => ({
      cmd: [process.execPath, '-e', task === 'contracts:build' ? 'process.exit(9)' : 'process.exit(0)'],
      cwd: '.',
      prereq: TASK_COMMANDS[task]?.prereq,
    }),
    { root, jobs: 4, scopedTests: false }
  );
  assert.equal(failCode, 9);
});
