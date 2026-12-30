#!/usr/bin/env node
// Focused or aggregate Vitest orchestration. Builds the shared contracts
// package and, only when integration tests are selected, prepares at most one
// Rust Core binary (reusing RUANGKIT_CORE_BIN when supplied).
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projects = ['web', 'server', 'contracts', 'integration'];
const args = process.argv.slice(2);
const coverage = args.includes('--coverage');
const requested = args.filter((arg) => !arg.startsWith('--'));
const selected = requested.length > 0 ? requested : projects;
for (const project of selected) {
  if (!projects.includes(project)) {
    console.error(`Unknown Vitest project: ${project}. Expected one of: ${projects.join(', ')}`);
    process.exit(2);
  }
}
function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...(options.env || {}) },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const tsc = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
run(tsc, ['-b', 'packages/contracts/tsconfig.json', '--pretty', 'false']);

let env = {};
if (selected.includes('integration')) {
  const supplied = process.env.RUANGKIT_CORE_BIN?.trim();
  if (supplied) {
    env = { RUANGKIT_CORE_BIN: path.resolve(root, supplied) };
  } else {
    const cargo = process.env.CARGO || 'cargo';
    run(cargo, ['build', '--locked', '--bin', 'ruangkit-core', '--manifest-path', path.join(root, 'ruangkit-core', 'Cargo.toml')], { env: { CARGO_TERM_COLOR: 'never' } });
    const targetDir = process.env.CARGO_TARGET_DIR
      ? path.resolve(root, process.env.CARGO_TARGET_DIR)
      : path.join(root, 'ruangkit-core', 'target');
    const binary = path.join(targetDir, 'debug', `ruangkit-core${process.platform === 'win32' ? '.exe' : ''}`);
    env = { RUANGKIT_CORE_BIN: binary };
  }
}
const vitest = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'vitest.cmd' : 'vitest');
const vitestArgs = ['run'];
for (const project of selected) vitestArgs.push('--project', project);
if (coverage) vitestArgs.push('--coverage');
try {
  execFileSync(vitest, vitestArgs, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
} catch (error) {
  process.exit(typeof error.status === 'number' ? error.status : 1);
}
