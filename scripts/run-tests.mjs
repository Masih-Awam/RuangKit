#!/usr/bin/env node
// Focused or aggregate Vitest orchestration. Builds the shared contracts
// package and, only when integration tests are selected, prepares at most one
// Rust Core binary (reusing RUANGKIT_CORE_BIN when supplied) plus verified
// content provenance.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCoreArtifact } from './lib/core-build.mjs';
import {
  assertValidCoreProvenance,
  defaultProvenancePath,
} from './lib/core-provenance.mjs';

export const VITEST_PROJECTS = ['web', 'server', 'contracts', 'integration'];
export const DEFAULT_VITEST_PROJECTS = ['web', 'server', 'contracts'];

export function parseRunArgs(argv) {
  const selected = [];
  const extraVitestArgs = [];
  const relatedFiles = [];
  const testFiles = [];
  let coverage = false;
  let skipContractsBuild = false;
  let changedRef;
  let hasChanged = false;
  let maxWorkers;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--coverage') {
      coverage = true;
      continue;
    }
    if (arg === '--skip-contracts-build') {
      skipContractsBuild = true;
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
    if (arg === '--changed') {
      hasChanged = true;
      const next = argv[index + 1];
      if (next && !next.startsWith('-') && !VITEST_PROJECTS.includes(next)) {
        changedRef = next;
        index += 1;
      }
      continue;
    }
    if (arg.startsWith('--changed=')) {
      const value = arg.slice('--changed='.length);
      if (!value) throw new Error('--changed= requires a non-empty ref');
      hasChanged = true;
      changedRef = value;
      continue;
    }
    if (arg === '--related') {
      const value = argv[index + 1];
      if (!value || value.startsWith('-')) {
        throw new Error('--related requires a file path');
      }
      relatedFiles.push(value);
      index += 1;
      continue;
    }
    if (arg.startsWith('--related=')) {
      const value = arg.slice('--related='.length);
      if (!value) throw new Error('--related requires a file path');
      relatedFiles.push(value);
      continue;
    }
    if (arg === '--file') {
      const value = argv[index + 1];
      if (!value || value.startsWith('-')) {
        throw new Error('--file requires a test file path');
      }
      testFiles.push(value);
      index += 1;
      continue;
    }
    if (arg.startsWith('--file=')) {
      const value = arg.slice('--file='.length);
      if (!value) throw new Error('--file requires a test file path');
      testFiles.push(value);
      continue;
    }
    if (arg === '--max-workers' || arg === '--maxWorkers') {
      const value = argv[index + 1];
      if (!value || !/^[1-9]\d*$/.test(value)) {
        throw new Error(`${arg} requires a positive integer`);
      }
      maxWorkers = value;
      index += 1;
      continue;
    }
    if (arg.startsWith('--max-workers=') || arg.startsWith('--maxWorkers=')) {
      const value = arg.split('=')[1];
      if (!value || !/^[1-9]\d*$/.test(value)) {
        throw new Error(`${arg.split('=')[0]} requires a positive integer`);
      }
      maxWorkers = value;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(
        `Unsupported test wrapper argument: ${arg}. Supported: --coverage, --reporter <value>, --changed [ref], --related <path>, --file <path>, --max-workers <n>, --skip-contracts-build, and Vitest project names (${VITEST_PROJECTS.join(', ')}).`
      );
    }
    if (!VITEST_PROJECTS.includes(arg)) {
      throw new Error(`Unknown Vitest project: ${arg}. Expected one of: ${VITEST_PROJECTS.join(', ')}`);
    }
    selected.push(arg);
  }
  if (hasChanged && relatedFiles.length > 0) {
    throw new Error('--changed cannot be combined with --related');
  }
  if (relatedFiles.length > 0 && testFiles.length > 0) {
    throw new Error('--related cannot be combined with --file');
  }
  if (hasChanged) {
    extraVitestArgs.push(changedRef ? `--changed=${changedRef}` : '--changed');
  }
  if (maxWorkers) {
    extraVitestArgs.push('--maxWorkers', maxWorkers);
  }
  return {
    coverage,
    skipContractsBuild,
    relatedFiles,
    testFiles,
    extraVitestArgs,
    selected: selected.length > 0 ? [...new Set(selected)] : DEFAULT_VITEST_PROJECTS,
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

function newestMtimeMs(dir) {
  let latest = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      latest = Math.max(latest, newestMtimeMs(full));
    } else if (entry.isFile()) {
      latest = Math.max(latest, fs.statSync(full).mtimeMs);
    }
  }
  return latest;
}

export function assertContractsFresh(root) {
  const distDir = path.join(root, 'packages', 'contracts', 'dist');
  const required = ['index.js', 'index.d.ts', 'tsconfig.tsbuildinfo'].map((f) => path.join(distDir, f));
  for (const file of required) {
    if (!fs.existsSync(file)) {
      throw new Error(`--skip-contracts-build rejected: missing ${path.relative(root, file)}. Run npm run build:contracts first.`);
    }
  }
  const outputMinMtime = Math.min(...required.slice(0, 2).map((f) => fs.statSync(f).mtimeMs));
  const srcMtime = newestMtimeMs(path.join(root, 'packages', 'contracts', 'src'));
  const cfgMtime = fs.statSync(path.join(root, 'packages', 'contracts', 'tsconfig.json')).mtimeMs;
  if (outputMinMtime < Math.max(srcMtime, cfgMtime)) {
    throw new Error('--skip-contracts-build rejected: packages/contracts/dist is stale relative to src/ or tsconfig.json.');
  }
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
    if (parsed.skipContractsBuild) {
      assertContractsFresh(root);
    } else {
      console.log('[test] Building @ruangkit/contracts...');
      run(tsc, ['-b', 'packages/contracts/tsconfig.json', '--pretty', 'false'], { cwd: root });
    }
    let env = {};
    if (parsed.selected.includes('integration')) {
      console.log('[test] Preparing integration Core binary...');
      env = prepareIntegrationBinary(root);
    }
    const vitest = path.join(
      root,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'vitest.cmd' : 'vitest'
    );
    const vitestArgs =
      parsed.relatedFiles.length > 0
        ? ['related', ...parsed.relatedFiles, '--run']
        : ['run'];
    for (const project of parsed.selected) vitestArgs.push('--project', project);
    if (parsed.coverage) vitestArgs.push('--coverage');
    vitestArgs.push(...parsed.extraVitestArgs);
    if (parsed.testFiles.length > 0) {
      vitestArgs.push(...parsed.testFiles);
    }
    console.log(`[test] Running Vitest for projects: ${parsed.selected.join(', ')}...`);
    const command = options.vitestCommand || vitest;
    const result = spawnSync(command, vitestArgs, {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, ...env },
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
