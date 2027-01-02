#!/usr/bin/env node
// Lightweight affected-task planner using Cargo metadata, workspace manifests,
// TypeScript project references and the first-party import graph.
// This is an optimization for focused local checks, not a replacement for full
// verification at integration checkpoints (runtime/Docker acceptance remains
// a separate documented prerequisite). Invalid graphs, unknown edges, cycles
// and root config/lockfile changes select conservative full static checks.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveTaskExecution, runPlanTasks } from './lib/affected-runner.mjs';
import {
  loadCargoGraph,
  loadTsGraph,
  packageForPath,
  packageManifests,
} from './lib/project-graph.mjs';
import {
  changedPathsFromGit,
  parseDiffNameStatus,
  parseDiffNameStatusZ,
  parseStatusZ,
  validateCommitModeWorktree,
} from './lib/affected-git.mjs';

export {
  changedPathsFromGit,
  parseDiffNameStatus,
  parseDiffNameStatusZ,
  parseStatusZ,
  validateCommitModeWorktree,
};

export const TASK_COMMANDS = {
  'repo:lines': { cmd: ['npm', 'run', 'check:lines'], cwd: '.' },
  'repo:boundaries': { cmd: ['npm', 'run', 'check:boundaries'], cwd: '.' },
  'repo:scripts': { cmd: ['npm', 'run', 'test:scripts'], cwd: '.' },
  'repo:npm-audit': { cmd: ['npm', 'audit', '--omit=dev'], cwd: '.' },
  'contracts:build': { cmd: ['npm', 'run', 'build:contracts'], cwd: '.' },
  'contracts:test': { cmd: ['npm', 'run', 'test:contracts'], cwd: '.', prereq: ['contracts:build'] },
  'web:lint': { cmd: ['npm', 'run', 'lint:web'], cwd: '.', prereq: ['contracts:build'] },
  'web:test': { cmd: ['npm', 'run', 'test:web'], cwd: '.', prereq: ['contracts:build'] },
  'web:build': { cmd: ['npm', 'run', 'build:web'], cwd: '.', prereq: ['contracts:build'] },
  'server:lint': { cmd: ['npm', 'run', 'lint:server'], cwd: '.', prereq: ['contracts:build'] },
  'server:test': { cmd: ['npm', 'run', 'test:server'], cwd: '.', prereq: ['contracts:build'] },
  'server:build': { cmd: ['npm', 'run', 'build:server'], cwd: '.', prereq: ['contracts:build'] },
  'integration:test': { cmd: ['npm', 'run', 'test:integration'], cwd: '.' },
  'cargo:fmt': { cmd: ['cargo', 'fmt', '--all', '--check'], cwd: 'ruangkit-core' },
  'cargo:check': { cmd: ['cargo', 'check', '--locked', '--workspace', '--all-targets'], cwd: 'ruangkit-core' },
  'cargo:clippy': { cmd: ['cargo', 'clippy', '--locked', '--workspace', '--all-targets', '--', '-D', 'warnings'], cwd: 'ruangkit-core' },
  'cargo:test': { cmd: ['cargo', 'test', '--locked', '--workspace', '--all-targets'], cwd: 'ruangkit-core' },
  'cargo:release': { cmd: ['cargo', 'build', '--locked', '--release', '-p', 'ruangkit-core', '--bin', 'ruangkit-core'], cwd: 'ruangkit-core' },
  'cargo:audit': { cmd: ['cargo', 'audit'], cwd: 'ruangkit-core' },
};

export const FULL_TASK_ORDER = [
  'repo:lines',
  'repo:boundaries',
  'repo:scripts',
  'repo:npm-audit',
  'contracts:build',
  'contracts:test',
  'web:lint',
  'web:test',
  'web:build',
  'server:lint',
  'server:test',
  'server:build',
  'cargo:fmt',
  'cargo:check',
  'cargo:clippy',
  'cargo:test',
  'cargo:release',
  'cargo:audit',
  'integration:test',
];

const TS_PACKAGE_TASKS = {
  '@ruangkit/contracts': ['contracts:test'],
  '@ruangkit/web': ['web:lint', 'web:test', 'web:build'],
  '@ruangkit/server': ['server:lint', 'server:test', 'server:build'],
};

const GLOBAL_PREFIXES = [
  'package.json',
  'package-lock.json',
  'bun.lock',
  'tsconfig.json',
  'tsconfig.base.json',
  'vitest.config.ts',
  'scripts/',
  '.github/',
  '.gitignore',
  '.env.example',
  'ruangkit-core/Cargo.toml',
  'ruangkit-core/Cargo.lock',
  'ruangkit-core/vendor/',
  'ruangkit-core/Dockerfile',
  'ruangkit-core/docker-compose',
  'ruangkit-core/installer/',
  'ruangkit-core/.cargo/',
];

// Explicitly harmless documentation only. Executable docs configs/fixtures
// (for example docs/integrations/*.json or *.example) stay conservative.
const HARMLESS_DOC_FILES = new Set([
  'README.md',
  'ruangkit-core/README.md',
  'docs/modular-architecture.md',
  'docs/local-sqlite-persistence.md',
  'docs/standalone-core-architecture.md',
  'docs/standalone-release-notes.md',
  'docs/integrations/home-assistant.md',
  'docs/integrations/mqtt-contract.md',
  'docs/integrations/openhab-mqtt-thing.md',
]);

const CORE_BOUNDARY_SEEDS = [
  'apps/server/src/infrastructure/RuangKitCoreClient.ts',
  'apps/server/src/infrastructure/RuangKitCoreRegistry.ts',
  'apps/server/src/infrastructure/CloudMqttClient.ts',
  'apps/server/src/features/core/WorkspaceCoreCommands.ts',
  'apps/server/src/features/integrations/WorkspaceCloudMqttCommands.ts',
  'apps/server/src/features/integrations/WorkspaceTuyaCommands.ts',
];
const CORE_BOUNDARY_PREFIXES = ['apps/server/src/infrastructure/coreClient/'];
const INTEGRATION_TEST_PREFIX = 'apps/server/test/integration/';

export function isDocsOnlyPath(file) {
  return HARMLESS_DOC_FILES.has(file);
}

function findCycle(edges) {
  const visiting = new Set();
  const visited = new Set();
  const stack = [];
  let cycle = null;
  const visit = (node) => {
    if (cycle) return;
    if (visiting.has(node)) {
      const index = stack.indexOf(node);
      cycle = [...stack.slice(index), node];
      return;
    }
    if (visited.has(node)) return;
    visiting.add(node);
    stack.push(node);
    for (const next of edges.get(node) || []) visit(next);
    stack.pop();
    visiting.delete(node);
    visited.add(node);
  };
  for (const node of edges.keys()) visit(node);
  return cycle;
}

function tsconfigPackageName(configPath, root) {
  const relative = path.relative(root, configPath).replace(/\\/g, '/');
  if (!relative.includes('/')) return 'ruangkit';
  if (relative.startsWith('apps/web/')) return '@ruangkit/web';
  if (relative.startsWith('apps/server/')) return '@ruangkit/server';
  if (relative.startsWith('packages/contracts/')) return '@ruangkit/contracts';
  return null;
}

export function buildPlannerPackageGraph(root, tsGraph) {
  const manifests = packageManifests(root);
  const edges = new Map();
  const errors = [];
  const known = new Set(['ruangkit', ...Object.keys(TS_PACKAGE_TASKS)]);
  for (const name of known) edges.set(name, new Set());
  for (const [name, manifest] of manifests.entries()) {
    if (!edges.has(name)) edges.set(name, new Set());
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const dep of Object.keys(manifest.json[section] || {})) {
        if (!dep.startsWith('@ruangkit/')) continue;
        if (!known.has(dep)) {
          errors.push(`${name} declares unknown workspace dependency ${dep}`);
          continue;
        }
        edges.get(name).add(dep);
      }
    }
  }
  for (const entry of tsGraph.imports) {
    const from = entry.package;
    if (!from) continue;
    if (!edges.has(from)) edges.set(from, new Set());
    if (entry.target.kind === 'package') {
      if (!known.has(entry.target.name)) {
        errors.push(`${from} imports unknown workspace package ${entry.target.name}`);
        continue;
      }
      edges.get(from).add(entry.target.name);
    } else if (entry.target.kind === 'file') {
      const to = packageForPath(entry.target.path);
      if (to && to !== from) {
        if (!known.has(to)) {
          errors.push(`${from} imports file in unknown package ${to}`);
          continue;
        }
        edges.get(from).add(to);
      }
    }
  }
  for (const relative of [
    'tsconfig.json',
    'apps/web/tsconfig.json',
    'apps/server/tsconfig.json',
    'packages/contracts/tsconfig.json',
  ]) {
    const absolute = path.join(root, relative);
    if (!fs.existsSync(absolute)) continue;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(absolute, 'utf8'));
    } catch (error) {
      errors.push(`invalid tsconfig ${relative}: ${error.message}`);
      continue;
    }
    const from = tsconfigPackageName(absolute, root);
    if (!from || !known.has(from)) {
      errors.push(`unknown package owner for ${relative}`);
      continue;
    }
    if (!edges.has(from)) edges.set(from, new Set());
    for (const ref of parsed.references || []) {
      if (!ref || typeof ref.path !== 'string') {
        errors.push(`invalid project reference in ${relative}`);
        continue;
      }
      const targetConfig = path.resolve(path.dirname(absolute), ref.path);
      const to = tsconfigPackageName(targetConfig, root);
      if (!to || !known.has(to)) {
        errors.push(`unknown project reference ${relative} -> ${ref.path}`);
        continue;
      }
      edges.get(from).add(to);
    }
  }
  const cycle = findCycle(edges);
  if (cycle) errors.push(`package-level dependency cycle ${cycle.join(' -> ')}`);
  const reverse = new Map();
  for (const node of edges.keys()) reverse.set(node, new Set());
  for (const [from, targets] of edges.entries()) {
    for (const to of targets) {
      if (!reverse.has(to)) reverse.set(to, new Set());
      reverse.get(to).add(from);
    }
  }
  return { edges, reverse, errors };
}

function computeCoreBoundaryConsumers(tsGraph) {
  const consumers = new Set();
  const queue = [];
  for (const file of tsGraph.files) {
    const isSeed =
      CORE_BOUNDARY_SEEDS.includes(file) ||
      CORE_BOUNDARY_PREFIXES.some((prefix) => file.startsWith(prefix));
    if (isSeed) {
      for (const entry of tsGraph.imports) {
        if (entry.from === file) consumers.add(file);
      }
      queue.push(file);
    }
  }
  const reverse = new Map();
  for (const [from, targets] of tsGraph.importsByFile.entries()) {
    for (const target of targets) {
      if (!reverse.has(target)) reverse.set(target, new Set());
      reverse.get(target).add(from);
    }
  }
  while (queue.length > 0) {
    const current = queue.shift();
    for (const importer of reverse.get(current) || []) {
      if (consumers.has(importer)) continue;
      consumers.add(importer);
      queue.push(importer);
    }
  }
  for (const file of tsGraph.files) {
    if (file.startsWith(INTEGRATION_TEST_PREFIX)) consumers.add(file);
  }
  return consumers;
}

function cargoTaskDefinitions(cargoGraph) {
  const defs = new Map();
  for (const name of cargoGraph.workspacePackages.keys()) {
    defs.set(`cargo:check:${name}`, {
      cmd: ['cargo', 'check', '--locked', '-p', name, '--all-targets'],
      cwd: 'ruangkit-core',
    });
    defs.set(`cargo:test:${name}`, {
      cmd: ['cargo', 'test', '--locked', '-p', name, '--all-targets'],
      cwd: 'ruangkit-core',
    });
    defs.set(`cargo:clippy:${name}`, {
      cmd: ['cargo', 'clippy', '--locked', '-p', name, '--all-targets', '--', '-D', 'warnings'],
      cwd: 'ruangkit-core',
    });
  }
  return defs;
}

function buildCargoPrefixMap(root, cargoGraph) {
  const entries = [];
  for (const [name, pkg] of cargoGraph.workspacePackages.entries()) {
    const dir = path.dirname(path.relative(root, pkg.manifest_path)).replace(/\\/g, '/');
    entries.push({ prefix: dir === '.' ? '' : dir, name });
  }
  entries.sort((a, b) => b.prefix.length - a.prefix.length);
  return entries;
}

function classifyChangedPath(file, { cargoPrefixMap }) {
  if (isDocsOnlyPath(file)) return { kind: 'docs' };
  if (
    file === 'packages/contracts/package.json' ||
    file === 'apps/web/package.json' ||
    file === 'apps/server/package.json'
  ) {
    if (file.startsWith('packages/contracts/')) return { kind: 'ts', package: '@ruangkit/contracts' };
    if (file.startsWith('apps/web/')) return { kind: 'ts', package: '@ruangkit/web' };
    return { kind: 'ts', package: '@ruangkit/server' };
  }
  for (const prefix of GLOBAL_PREFIXES) {
    if (prefix.endsWith('/') ? file.startsWith(prefix) : file === prefix) {
      return { kind: 'global', reason: `shared/root config: ${prefix}` };
    }
  }
  for (const entry of cargoPrefixMap) {
    if (entry.prefix && (file === entry.prefix || file.startsWith(`${entry.prefix}/`))) {
      return { kind: 'cargo', package: entry.name };
    }
  }
  if (file.startsWith('apps/web/')) return { kind: 'ts', package: '@ruangkit/web' };
  if (file.startsWith('apps/server/')) return { kind: 'ts', package: '@ruangkit/server' };
  if (file.startsWith('packages/contracts/')) return { kind: 'ts', package: '@ruangkit/contracts' };
  if (file.startsWith('ruangkit-core/') && !file.startsWith('ruangkit-core/dist/')) {
    return { kind: 'cargo', package: 'ruangkit-core' };
  }
  return { kind: 'unknown', reason: `unknown path: ${file}` };
}

function reverseClosure(startNodes, reverseEdges) {
  const affected = new Set(startNodes);
  const queue = [...affected];
  const reasons = new Map(startNodes.map((node) => [node, node]));
  while (queue.length > 0) {
    const node = queue.shift();
    for (const dependent of reverseEdges.get(node) || []) {
      if (affected.has(dependent)) continue;
      affected.add(dependent);
      reasons.set(dependent, `depends on ${node}`);
      queue.push(dependent);
    }
  }
  return { affected, reasons };
}

function topologicalPackages(packages, edges) {
  const result = [];
  const visiting = new Set();
  const visited = new Set();
  const visit = (name) => {
    if (visited.has(name) || visiting.has(name)) return;
    visiting.add(name);
    for (const dep of edges.get(name) || []) {
      if (packages.has(dep)) visit(dep);
    }
    visiting.delete(name);
    visited.add(name);
    result.push(name);
  };
  for (const name of packages) visit(name);
  return result;
}

function fullPlan(cargoGraph, root, reason, decisions = []) {
  const selected = new Map(FULL_TASK_ORDER.map((task) => [task, `conservative full verification: ${reason}`]));
  return {
    full: true,
    docsOnly: false,
    noChanges: false,
    conservativeReason: reason,
    tasks: [...FULL_TASK_ORDER],
    selected,
    decisions,
    cargoGraph,
    root,
  };
}

export function planAffected({ changedPaths, cargoGraph, tsGraph, root = process.cwd(), conservativeReason = null }) {
  if (conservativeReason) {
    return fullPlan(cargoGraph, root, conservativeReason);
  }
  const cargoTasks = cargoTaskDefinitions(cargoGraph);
  const cargoPrefixMap = buildCargoPrefixMap(root, cargoGraph);
  const packageGraph = buildPlannerPackageGraph(root, tsGraph);
  if (packageGraph.errors.length > 0) {
    return fullPlan(
      cargoGraph,
      root,
      `package graph invalid: ${packageGraph.errors.join('; ')}`,
      [{ path: '(graph)', kind: 'global', reason: packageGraph.errors.join('; ') }]
    );
  }
  const boundaryConsumers = computeCoreBoundaryConsumers(tsGraph);

  const selected = new Map();
  const decisions = [];
  const select = (task, reason) => {
    if (!selected.has(task)) selected.set(task, reason);
  };
  let full = false;
  const fullReasons = [];
  const seedTs = new Set();
  const seedCargo = new Set();
  const tsReasons = new Map();
  const cargoReasons = new Map();
  let integrationReason = null;
  let hasCodeChange = false;

  for (const file of changedPaths) {
    const classification = classifyChangedPath(file, { cargoPrefixMap });
    decisions.push({ path: file, ...classification });
    if (classification.kind === 'docs') continue;
    if (classification.kind === 'global' || classification.kind === 'unknown') {
      full = true;
      fullReasons.push(`${file} (${classification.reason || classification.kind})`);
      continue;
    }
    hasCodeChange = true;
    if (classification.kind === 'ts') {
      if (!(classification.package in TS_PACKAGE_TASKS)) {
        full = true;
        fullReasons.push(`${file} (unknown TS package)`);
        continue;
      }
      seedTs.add(classification.package);
      if (!tsReasons.has(classification.package)) tsReasons.set(classification.package, `changed: ${file}`);
      if (boundaryConsumers.has(file) || file.startsWith(INTEGRATION_TEST_PREFIX)) {
        integrationReason = integrationReason || `cross-boundary producer/consumer changed: ${file}`;
      }
    } else if (classification.kind === 'cargo') {
      if (!cargoGraph.workspacePackages.has(classification.package)) {
        full = true;
        fullReasons.push(`${file} (unknown Cargo package)`);
        continue;
      }
      seedCargo.add(classification.package);
      if (!cargoReasons.has(classification.package)) cargoReasons.set(classification.package, `changed: ${file}`);
      if (file.startsWith('ruangkit-core/contracts/')) {
        integrationReason = integrationReason || `changed: ${file}`;
      }
    }
  }

  if (full) {
    const preview = fullReasons.slice(0, 4).join('; ');
    const reason = `${preview}${fullReasons.length > 4 ? `; +${fullReasons.length - 4} more path(s)` : ''}`;
    return { ...fullPlan(cargoGraph, root, reason, decisions), decisions };
  }

  if (seedTs.size === 0 && seedCargo.size === 0 && integrationReason === null) {
    const docsOnly = changedPaths.length > 0 && changedPaths.every(isDocsOnlyPath);
    return {
      full: false,
      docsOnly,
      noChanges: changedPaths.length === 0,
      tasks: [],
      selected,
      decisions,
      cargoGraph,
      root,
    };
  }

  // Architecture and line guards apply to ordinary source-change plans.
  select('repo:lines', 'source/config change requires line-limit guard');
  select('repo:boundaries', 'source/config change requires dependency-boundary guard');

  const tsClosure = reverseClosure([...seedTs], packageGraph.reverse);
  const cargoEdges = cargoGraph.internalEdgesWithDev || cargoGraph.internalEdges;
  const cargoReverse = new Map();
  for (const [from, targets] of cargoEdges.entries()) {
    for (const to of targets) {
      if (!cargoReverse.has(to)) cargoReverse.set(to, new Set());
      cargoReverse.get(to).add(from);
    }
  }
  const cargoClosure = reverseClosure([...seedCargo], cargoReverse);
  for (const packageName of tsClosure.affected) {
    for (const task of TS_PACKAGE_TASKS[packageName] || []) {
      const reason =
        tsReasons.get(packageName) ||
        `affected TS dependent ${packageName} (${tsClosure.reasons.get(packageName)})`;
      select(task, reason);
    }
  }
  if (tsClosure.affected.has('@ruangkit/contracts') && seedTs.size > 0) {
    integrationReason = integrationReason || 'shared @ruangkit/contracts changed';
  }
  if (seedTs.has('@ruangkit/contracts')) {
    integrationReason = integrationReason || 'shared @ruangkit/contracts changed';
  }
  if (integrationReason) select('integration:test', integrationReason);

  if (seedCargo.size > 0) {
    select('cargo:fmt', 'Rust source/config change requires formatting gate');
  }
  const orderedCargo = topologicalPackages(cargoClosure.affected, cargoEdges);
  for (const packageName of orderedCargo) {
    const reason =
      cargoReasons.get(packageName) ||
      `affected Cargo dependent ${packageName} (${cargoClosure.reasons.get(packageName)})`;
    select(`cargo:check:${packageName}`, reason);
    select(`cargo:test:${packageName}`, reason);
    select(`cargo:clippy:${packageName}`, reason);
  }
  if (seedCargo.size > 0 && cargoClosure.affected.has('ruangkit-core')) {
    select('integration:test', integrationReason || 'root runtime composition depends on changed Cargo crate');
  }

  for (const task of Object.keys(TASK_COMMANDS)) {
    const prereqs = TASK_COMMANDS[task].prereq || [];
    if (!selected.has(task)) continue;
    for (const prereq of prereqs) select(prereq, `required prerequisite for ${task}`);
  }
  for (const [task, taskDef] of cargoTasks.entries()) {
    for (const prereq of taskDef.prereq || []) {
      if (selected.has(task)) select(prereq, `required prerequisite for ${task}`);
    }
  }
  const orderedSelected = orderSelectedTasks(selected, cargoGraph, cargoTasks);
  return {
    full: false,
    docsOnly: false,
    noChanges: false,
    tasks: orderedSelected,
    selected,
    decisions,
    cargoGraph,
    root,
  };
}

function orderSelectedTasks(selected, cargoGraph, cargoTasks) {
  const ordered = [];
  const push = (task) => {
    if (selected.has(task)) ordered.push(task);
  };
  if (selected.has('repo:lines') || selected.has('repo:boundaries') || selected.has('repo:scripts')) {
    push('repo:lines');
    push('repo:boundaries');
    push('repo:scripts');
  }
  if (selected.size > 0 && selected.has('repo:npm-audit')) push('repo:npm-audit');
  push('contracts:build');
  push('contracts:test');
  push('web:lint');
  push('web:test');
  push('web:build');
  push('server:lint');
  push('server:test');
  push('server:build');
  push('cargo:fmt');
  push('cargo:check');
  push('cargo:clippy');
  push('cargo:test');
  push('cargo:release');
  push('cargo:audit');
  const cargoEdges = cargoGraph.internalEdges || new Map();
  const selectedPackages = new Set();
  for (const name of cargoGraph.workspacePackages.keys()) {
    if (
      selected.has(`cargo:check:${name}`) ||
      selected.has(`cargo:test:${name}`) ||
      selected.has(`cargo:clippy:${name}`)
    ) {
      selectedPackages.add(name);
    }
  }
  const packages = topologicalPackages(selectedPackages, cargoEdges);
  for (const packageName of packages) {
    push(`cargo:check:${packageName}`);
    push(`cargo:test:${packageName}`);
    push(`cargo:clippy:${packageName}`);
  }
  push('integration:test');
  return ordered;
}

export function availableTaskNames(cargoGraph) {
  return [...Object.keys(TASK_COMMANDS), ...cargoTaskDefinitions(cargoGraph).keys()];
}

function taskCommand(task, cargoTasks) {
  return TASK_COMMANDS[task] || cargoTasks.get(task);
}


function parseArgs(argv) {
  const options = {
    base: null,
    head: null,
    local: false,
    dryRun: false,
    run: false,
    scopedTests: false,
    jobs: 1,
    root: process.cwd(),
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--base' || arg === '--head' || arg === '--root') {
      const value = argv[index + 1];
      if (!value) throw new Error(`${arg} requires a value`);
      options[arg.slice(2)] = value;
      index += 1;
    } else if (arg === '--jobs' || arg === '-j') {
      const value = argv[index + 1];
      if (!value || !/^[1-9]\d*$/.test(value)) throw new Error(`${arg} requires a positive integer`);
      options.jobs = Number(value);
      index += 1;
    } else if (arg.startsWith('--jobs=')) {
      const value = arg.slice('--jobs='.length);
      if (!value || !/^[1-9]\d*$/.test(value)) throw new Error('--jobs= requires a positive integer');
      options.jobs = Number(value);
    } else if (arg === '--local') options.local = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--run') options.run = true;
    else if (arg === '--scoped-tests') options.scopedTests = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.base || options.head) {
    if (!options.base || !options.head) throw new Error('--base and --head must be provided together');
    if (options.local) throw new Error('--local cannot be combined with --base/--head');
  } else if (!options.local) {
    options.local = true;
  }
  if (options.run && options.dryRun) throw new Error('Choose either --dry-run or --run');
  if (!options.run) options.dryRun = true;
  options.root = path.resolve(options.root);
  return options;
}

export function planFromRepository(options) {
  const root = path.resolve(options.root);
  const cargoGraph = loadCargoGraph(root);
  for (const pkg of cargoGraph.workspacePackages.values()) {
    pkg.manifest_path = path.resolve(pkg.manifest_path);
  }
  const tsGraph = loadTsGraph(root);
  if (options.conservativeReason) {
    return fullPlan(cargoGraph, root, options.conservativeReason, [
      { path: '(git history)', kind: 'global', reason: options.conservativeReason },
    ]);
  }
  const changed = changedPathsFromGit({
    root,
    base: options.base,
    head: options.head,
    local: options.local,
  });
  if (changed.conservativeReason) {
    return fullPlan(cargoGraph, root, changed.conservativeReason, [
      { path: '(git history)', kind: 'global', reason: changed.conservativeReason },
    ]);
  }
  return planAffected({ changedPaths: changed.paths, cargoGraph, tsGraph, root });
}

function truncate(text, limit = 300) {
  const value = String(text);
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

export { resolveTaskExecution, runPlanTasks };

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  let plan;
  try {
    plan = planFromRepository(options);
  } catch (error) {
    console.error(`Affected planner failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  const cargoTasks = cargoTaskDefinitions(plan.cargoGraph);
  if (plan.noChanges) {
    console.log('No changed paths; no tasks selected.');
  } else if (plan.docsOnly) {
    console.log('Only explicitly harmless documentation paths changed; no build/test tasks selected.');
  } else if (plan.full) {
    console.log(`Full static verification selected (conservative: ${truncate(plan.conservativeReason, 240)})`);
    console.log('Runtime integration/Docker acceptance checks remain separate documented prerequisites.');
  } else {
    console.log(`Affected plan: ${plan.tasks.length} task(s) selected for focused static checks.`);
  }
  for (const task of plan.tasks) {
    console.log(`SELECT ${task}  # ${truncate(plan.selected.get(task) || 'affected', 300)}`);
  }
  if (!plan.full && !plan.docsOnly && !plan.noChanges) {
    const available = availableTaskNames(plan.cargoGraph);
    for (const task of available) {
      if (!plan.selected.has(task)) console.log(`SKIP   ${task}  # not affected`);
    }
  }
  if (options.run) {
    const exitCode = await runPlanTasks(plan, (task) => taskCommand(task, cargoTasks), options);
    if (exitCode !== 0) process.exit(exitCode);
  }
}
