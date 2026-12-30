#!/usr/bin/env node
// Focused or aggregate Vitest orchestration. Builds the shared contracts
// package and, only when integration tests are selected, prepares at most one
// Rust Core binary (reusing RUANGKIT_CORE_BIN when supplied) plus verified
// content provenance.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCoreArtifact } from './lib/core-build.mjs';
import {
  assertValidCoreProvenance,
  defaultProvenancePath,
} from './lib/core-provenance.mjs';

export const VITEST_PROJECTS = ['web', 'server', 'contracts', 'integration'];

export function parseRunArgs(argv) {
  const selected = [];
  const extraVitestArgs = [];
  let coverage = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--coverage') {
      coverage = true;
      continue;
    }
    if (arg === '--reporter') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('--reporter requires a value');
      }
      extraVitestArgs.push('--reporter', value);
      index += 1;
      continue;
    }
    if (arg.startsWith('--reporter=')) {
      if (arg.length <= '--reporter='.length) throw new Error('--reporter requires a value');
      extraVitestArgs.push(arg);
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unsupported test wrapper argument: ${arg}. Supported: --coverage, --reporter <value>, and Vitest project names (${VITEST_PROJECTS.join(', ')}).`);
    }
    if (!VITEST_PROJECTS.includes(arg)) {
      throw new Error(`Unknown Vitest project: ${arg}. Expected one of: ${VITEST_PROJECTS.join(', ')}`);
    }
    selected.push(arg);
  }
  return {
    coverage,
    extraVitestArgs,
    selected: selected.length > 0 ? [...new Set(selected)] : VITEST_PROJECTS,
  };
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: options.cwd,
    stdio: options.stdio || 'inherit',
    encoding: options.encoding,
    env: { ...process.env, ...(options.env || {}) },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const error = new Error(`${command} ${commandArgs.join(' ')} exited with status ${result.status}`);
    error.status = result.status ?? 1;
    throw error;
  }
  return result;
}

function expectedCoreBuildConfig() {
  const profile = process.env.RUANGKIT_CORE_PROFILE?.trim() || 'debug';
  const features = (process.env.RUANGKIT_CORE_FEATURES?.trim() || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return { profile, features };
}

function prepareIntegrationBinary(root) {
  const supplied = process.env.RUANGKIT_CORE_BIN?.trim();
  if (supplied) {
    const binary = path.resolve(root, supplied);
    const provenancePath = process.env.RUANGKIT_CORE_PROVENANCE?.trim()
      ? path.resolve(root, process.env.RUANGKIT_CORE_PROVENANCE)
      : undefined;
    const { profile, features } = expectedCoreBuildConfig();
    assertValidCoreProvenance(root, binary, {
      provenancePath,
      expectedProfile: profile,
      expectedFeatures: features,
    });
    return {
      RUANGKIT_CORE_BIN: binary,
      RUANGKIT_CORE_PROVENANCE: provenancePath || defaultProvenancePath(binary),
      RUANGKIT_CORE_PROFILE: profile,
      RUANGKIT_CORE_FEATURES: features.join(','),
    };
  }
  const result = buildCoreArtifact(root, { profile: 'debug', features: [] });
  return {
    RUANGKIT_CORE_BIN: result.binaryPath,
    RUANGKIT_CORE_PROVENANCE: result.provenancePath,
    RUANGKIT_CORE_PROFILE: 'debug',
    RUANGKIT_CORE_FEATURES: '',
  };
}

export function runTests(root, argv, options = {}) {
  let parsed;
  try {
    parsed = parseRunArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  const tsc = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  try {
    run(tsc, ['-b', 'packages/contracts/tsconfig.json', '--pretty', 'false'], { cwd: root });
    let env = {};
    if (parsed.selected.includes('integration')) {
      env = prepareIntegrationBinary(root);
    }
    const vitest = path.join(
      root,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'vitest.cmd' : 'vitest'
    );
    const vitestArgs = ['run'];
    for (const project of parsed.selected) vitestArgs.push('--project', project);
    if (parsed.coverage) vitestArgs.push('--coverage');
    vitestArgs.push(...parsed.extraVitestArgs);
    const command = options.vitestCommand || vitest;
    const existingNodeOptions = process.env.NODE_OPTIONS?.trim() || '';
    const nodeOptions = existingNodeOptions.includes('--disable-warning=ExperimentalWarning')
      ? existingNodeOptions
      : `${existingNodeOptions} --disable-warning=ExperimentalWarning`.trim();
    const result = spawnSync(command, vitestArgs, {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, ...env, NODE_OPTIONS: nodeOptions },
    });
    if (result.error) throw result.error;
    return result.status ?? 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return typeof error.status === 'number' ? error.status : 1;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  process.exit(runTests(root, process.argv.slice(2)));
}
