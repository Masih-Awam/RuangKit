import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_VITEST_PROJECTS, parseRunArgs, runTests } from '../run-tests.mjs';

test('test wrapper defaults to unit/component projects excluding integration', () => {
  assert.deepEqual(DEFAULT_VITEST_PROJECTS, ['web', 'server', 'contracts']);
  assert.deepEqual(parseRunArgs([]), {
    coverage: false,
    extraVitestArgs: [],
    selected: ['web', 'server', 'contracts'],
  });
  assert.deepEqual(parseRunArgs(['integration']), {
    coverage: false,
    extraVitestArgs: [],
    selected: ['integration'],
  });
  assert.deepEqual(parseRunArgs(['--coverage', 'web', 'server', '--reporter=dot']), {
    coverage: true,
    extraVitestArgs: ['--reporter=dot'],
    selected: ['web', 'server'],
  });
  assert.deepEqual(parseRunArgs(['--reporter', 'verbose', 'contracts']), {
    coverage: false,
    extraVitestArgs: ['--reporter', 'verbose'],
    selected: ['contracts'],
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

test('test wrapper rejects unknown flags, missing reporter values and unknown projects', () => {
  for (const args of [
    ['--unknown-flag'],
    ['--reporter'],
    ['--reporter='],
    ['--reporter', '--coverage'],
    ['web', 'mystery'],
  ]) {
    assert.throws(() => parseRunArgs(args), /Unsupported|requires a value|Unknown Vitest project/, args.join(' '));
  }
});
