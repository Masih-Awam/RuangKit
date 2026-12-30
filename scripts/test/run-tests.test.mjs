import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRunArgs } from '../run-tests.mjs';

test('test wrapper accepts documented coverage/reporter options and projects', () => {
  assert.deepEqual(parseRunArgs([]), {
    coverage: false,
    extraVitestArgs: [],
    selected: ['web', 'server', 'contracts', 'integration'],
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
