import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_VITEST_PROJECTS, assertContractsFresh, parseRunArgs, runTests } from '../run-tests.mjs';

test('test wrapper defaults to unit/component projects excluding integration', () => {
  assert.deepEqual(DEFAULT_VITEST_PROJECTS, ['web', 'server', 'contracts']);
  assert.deepEqual(parseRunArgs([]), {
    coverage: false,
    skipContractsBuild: false,
    relatedFiles: [],
    testFiles: [],
    extraVitestArgs: [],
    selected: ['web', 'server', 'contracts'],
  });
  assert.deepEqual(parseRunArgs(['integration']), {
    coverage: false,
    skipContractsBuild: false,
    relatedFiles: [],
    testFiles: [],
    extraVitestArgs: [],
    selected: ['integration'],
  });
  assert.deepEqual(parseRunArgs(['--coverage', 'web', 'server', '--reporter=dot']), {
    coverage: true,
    skipContractsBuild: false,
    relatedFiles: [],
    testFiles: [],
    extraVitestArgs: ['--reporter=dot'],
    selected: ['web', 'server'],
  });
  assert.deepEqual(parseRunArgs(['--reporter', 'verbose', 'contracts']), {
    coverage: false,
    skipContractsBuild: false,
    relatedFiles: [],
    testFiles: [],
    extraVitestArgs: ['--reporter', 'verbose'],
    selected: ['contracts'],
  });
  assert.deepEqual(
    parseRunArgs([
      'web',
      '--related',
      'apps/web/src/shared/utils/deviceMetricHelpers.ts',
      '--max-workers=2',
      '--skip-contracts-build',
    ]),
    {
      coverage: false,
      skipContractsBuild: true,
      relatedFiles: ['apps/web/src/shared/utils/deviceMetricHelpers.ts'],
      testFiles: [],
      extraVitestArgs: ['--maxWorkers', '2'],
      selected: ['web'],
    }
  );
  assert.deepEqual(parseRunArgs(['server', '--changed', 'origin/dev']), {
    coverage: false,
    skipContractsBuild: false,
    relatedFiles: [],
    testFiles: [],
    extraVitestArgs: ['--changed=origin/dev'],
    selected: ['server'],
  });
  assert.deepEqual(parseRunArgs(['web', '--file', 'apps/web/test/index.test.ts']), {
    coverage: false,
    skipContractsBuild: false,
    relatedFiles: [],
    testFiles: ['apps/web/test/index.test.ts'],
    extraVitestArgs: [],
    selected: ['web'],
  });
});

test('test wrapper propagates non-zero exit status from vitest command', () => {
  const root = process.cwd();
  const status = runTests(root, ['contracts'], {
    vitestCommand: process.execPath,
  });
  // node --project contracts exits with 9 (bad option), propagated as non-zero
  assert.notEqual(status, 0);
});

test('test wrapper rejects unknown flags, missing reporter values, invalid scoped args and unknown projects', () => {
  for (const args of [
    ['--unknown-flag'],
    ['--reporter'],
    ['--reporter='],
    ['--reporter', '--coverage'],
    ['--related'],
    ['--related='],
    ['--file'],
    ['--file='],
    ['--changed='],
    ['--max-workers', '0'],
    ['--max-workers', 'abc'],
    ['--changed', '--related', 'apps/web/src/index.ts'],
    ['--related', 'apps/web/src/index.ts', '--file', 'apps/web/test/index.test.ts'],
    ['web', 'mystery'],
  ]) {
    assert.throws(
      () => parseRunArgs(args),
      /Unsupported|requires|cannot be combined|Unknown Vitest project/,
      args.join(' ')
    );
  }
});

test('assertContractsFresh rejects missing or stale contracts outputs and passes when fresh', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-contracts-fresh-'));
  try {
    fs.mkdirSync(path.join(dir, 'packages/contracts/src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'packages/contracts/tsconfig.json'), '{}');
    fs.writeFileSync(path.join(dir, 'packages/contracts/src/index.ts'), 'export const x = 1;\n');

    assert.throws(() => assertContractsFresh(dir), /missing/);

    const distDir = path.join(dir, 'packages/contracts/dist');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.js'), 'export const x = 1;\n');
    fs.writeFileSync(path.join(distDir, 'index.d.ts'), 'export declare const x: number;\n');
    fs.writeFileSync(path.join(distDir, 'tsconfig.tsbuildinfo'), '{}');

    // Backdate dist outputs to simulate stale artifacts.
    const past = new Date(Date.now() - 10_000);
    fs.utimesSync(path.join(distDir, 'index.js'), past, past);
    fs.utimesSync(path.join(distDir, 'index.d.ts'), past, past);
    assert.throws(() => assertContractsFresh(dir), /stale/);
    assert.notEqual(runTests(dir, ['contracts', '--skip-contracts-build']), 0);

    // Refresh dist timestamps -> passes freshness check.
    const future = new Date(Date.now() + 5_000);
    fs.utimesSync(path.join(distDir, 'index.js'), future, future);
    fs.utimesSync(path.join(distDir, 'index.d.ts'), future, future);
    assert.doesNotThrow(() => assertContractsFresh(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
