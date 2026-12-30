#!/usr/bin/env node
// Lightweight affected-task planner using Cargo metadata, workspace manifests
// and the first-party TypeScript import graph. This is an optimization, not a
// replacement for full verification at integration checkpoints.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCargoGraph, loadTsGraph } from './lib/project-graph.mjs';

export const TASK_COMMANDS = {
  'repo:lines': { cmd: ['npm', 'run', 'check:lines'], cwd: '.' },
  'repo:boundaries': { cmd: ['npm', 'run', 'check:boundaries'], cwd: '.' },
  'repo:scripts': { cmd: ['npm', 'run', 'test:scripts'], cwd: '.' },
  'contracts:build': { cmd: ['npm', 'run', 'build:contracts'], cwd: '.' },
  'contracts:test': { cmd: ['npx', 'vitest', 'run', '--project', 'contracts'], cwd: '.', prereq: ['contracts:build'] },
  'web:lint': { cmd: ['npm', 'run', 'lint:web'], cwd: '.', prereq: ['contracts:build'] },
  'web:test': { cmd: ['npm', 'run', 'test:web'], cwd: '.', prereq: ['contracts:build'] },
  'web:build': { cmd: ['npm', 'run', 'build:web'], cwd: '.', prereq: ['contracts:build'] },
  'server:lint': { cmd: ['npm', 'run', 'lint:server'], cwd: '.', prereq: ['contracts:build'] },
  'server:test': { cmd: ['npm', 'run', 'test:server'], cwd: '.', prereq: ['contracts:build'] },
  'server:build': { cmd: ['npm', 'run', 'build:server'], cwd: '.', prereq: ['contracts:build'] },
  'integration:test': { cmd: ['npm', 'run', 'test:integration'], cwd: '.' },
};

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

export function isDocsOnlyPath(file) {
  return (
    file.startsWith('docs/') ||
    file === 'README.md' ||
    file === 'ruangkit-core/README.md'
  );
}

function cargoTaskDefinitions(cargoGraph) {
  const defs = new Map();
  for (const name of cargoGraph.workspacePackages.keys()) {
    const prefix = ['cargo', '--locked'];
    defs.set(`cargo:check:${name}`, {
      cmd: [...prefix, 'check', '-p', name, '--all-targets'],
      cwd: 'ruangkit-core',
    });
    defs.set(`cargo:test:${name}`, {
      cmd: [...prefix, 'test', '-p', name, '--all-targets'],
      cwd: 'ruangkit-core',
    });
    defs.set(`cargo:clippy:${name}`, {
      cmd: [...prefix, 'clippy', '-p', name, '--all-targets', '--', '-D', 'warnings'],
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

function classifyChangedPath(file, { cargoPrefixMap, tsGraph }) {
  if (isDocsOnlyPath(file)) return { kind: 'docs' };
  if (file === 'packages/contracts/package.json' || file === 'apps/web/package.json' || file === 'apps/server/package.json') {
    // Package manifest changes are local to their package unless lockfile/tooling.
    if (file.startsWith('packages/contracts/')) return { kind: 'ts', package: '@ruangkit/contracts' };
    if (file.startsWith('apps/web/')) return { kind: 'ts', package: '@ruangkit/web' };
    if (file.startsWith('apps/server/')) return { kind: 'ts', package: '@ruangkit/server' };
  }
  for (const prefix of GLOBAL_PREFIXES) {
    if (prefix.endsWith('/') ? file.startsWith(prefix) : file === prefix) {
      return { kind: 'global', reason: `shared/root config: ${prefix}` };
    }
  }
  if (file.startsWith('apps/web/')) return { kind: 'ts', package: '@ruangkit/web' };
  if (file.startsWith('apps/server/')) return { kind: 'ts', package: '@ruangkit/server' };
  if (file.startsWith('packages/contracts/')) return { kind: 'ts', package: '@ruangkit/contracts' };
  for (const entry of cargoPrefixMap) {
    if (entry.prefix && (file === entry.prefix || file.startsWith(`${entry.prefix}/`))) {
      return { kind: 'cargo', package: entry.name };
    }
  }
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

export function planAffected({ changedPaths, cargoGraph, tsGraph, root = process.cwd() }) {
  const cargoTasks = cargoTaskDefinitions(cargoGraph);
  const cargoPrefixMap = buildCargoPrefixMap(root, cargoGraph);
  const allTaskNames = [
    ...Object.keys(TASK_COMMANDS),
    ...cargoTasks.keys(),
  ];

  // Build reverse package graphs from actual manifests/imports.
  const tsPackageEdges = new Map();
  for (const packageName of Object.keys(TS_PACKAGE_TASKS)) tsPackageEdges.set(packageName, new Set());
  for (const entry of tsGraph.imports) {
    if (!entry.package) continue;
    if (entry.target.kind === 'package' && entry.target.name in TS_PACKAGE_TASKS) {
      tsPackageEdges.get(entry.package).add(entry.target.name);
    } else if (entry.target.kind === 'file') {
      const targetPackage = tsGraph.packageForPath(entry.target.path);
      if (targetPackage && targetPackage !== entry.package) {
        tsPackageEdges.get(entry.package).add(targetPackage);
      }
    }
  }
  const tsReverse = new Map();
  for (const [from, targets] of tsPackageEdges.entries()) {
    for (const to of targets) {
      if (!tsReverse.has(to)) tsReverse.set(to, new Set());
      tsReverse.get(to).add(from);
    }
  }
  const cargoEdges = cargoGraph.internalEdgesWithDev || cargoGraph.internalEdges;
  const cargoReverse = new Map();
  for (const [from, targets] of cargoEdges.entries()) {
    for (const to of targets) {
      if (!cargoReverse.has(to)) cargoReverse.set(to, new Set());
      cargoReverse.get(to).add(from);
    }
  }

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

  for (const file of changedPaths) {
    const classification = classifyChangedPath(file, { cargoPrefixMap, tsGraph });
    decisions.push({ path: file, ...classification });
    if (classification.kind === 'docs') continue;
    if (classification.kind === 'global' || classification.kind === 'unknown') {
      full = true;
      fullReasons.push(`${file} (${classification.reason || classification.kind})`);
      continue;
    }
    if (classification.kind === 'ts') {
      if (!(classification.package in TS_PACKAGE_TASKS)) {
        full = true;
        fullReasons.push(`${file} (unknown TS package)`);
        continue;
      }
      seedTs.add(classification.package);
      if (!tsReasons.has(classification.package)) tsReasons.set(classification.package, `changed: ${file}`);
      if (file.startsWith('apps/server/test/integration/')) integrationReason = `changed: ${file}`;
    } else if (classification.kind === 'cargo') {
      if (!cargoGraph.workspacePackages.has(classification.package)) {
        full = true;
        fullReasons.push(`${file} (unknown Cargo package)`);
        continue;
      }
      seedCargo.add(classification.package);
      if (!cargoReasons.has(classification.package)) cargoReasons.set(classification.package, `changed: ${file}`);
      if (file.startsWith('ruangkit-core/contracts/')) integrationReason = `changed: ${file}`;
    }
  }

  if (full) {
    const preview = fullReasons.slice(0, 4).join('; ');
    const reason = `conservative full verification: ${preview}${fullReasons.length > 4 ? `; +${fullReasons.length - 4} more path(s)` : ''}`;
    for (const task of fullTaskOrder(cargoGraph, cargoTasks)) select(task, reason);
    return { full: true, docsOnly: false, tasks: orderTasks(allTaskNames, selected, cargoGraph), selected, decisions };
  }

  if (seedTs.size === 0 && seedCargo.size === 0 && integrationReason === null) {
    const docsOnly = changedPaths.length > 0 && changedPaths.every(isDocsOnlyPath);
    return { full: false, docsOnly, noChanges: changedPaths.length === 0, tasks: [], selected, decisions };
  }

  const tsClosure = reverseClosure([...seedTs], tsReverse);
  const cargoClosure = reverseClosure([...seedCargo], cargoReverse);
  for (const packageName of tsClosure.affected) {
    for (const task of TS_PACKAGE_TASKS[packageName] || []) {
      const reason = tsReasons.get(packageName) || `affected TS package ${packageName} (${tsClosure.reasons.get(packageName)})`;
      select(task, reason);
    }
  }
  if (tsClosure.affected.has('@ruangkit/contracts') && seedTs.size > 0) {
    integrationReason = integrationReason || 'shared @ruangkit/contracts changed';
  }
  // Package manifest/reference editing outside packages maps to package-level only.
  if (seedTs.has('@ruangkit/contracts')) integrationReason = integrationReason || 'shared @ruangkit/contracts changed';
  if (integrationReason) select('integration:test', integrationReason);
  if (seedTs.size > 0) {
    // Ensure contract build runs as prerequisite for TS project tasks that need it.
    for (const task of ['contracts:test', 'web:lint', 'web:test', 'web:build', 'server:lint', 'server:test', 'server:build']) {
      if (selected.has(task)) select('contracts:build', 'required prerequisite for TypeScript project checks');
    }
  }

  const orderedCargo = topologicalPackages(cargoClosure.affected, cargoEdges);
  for (const packageName of orderedCargo) {
    const reason = cargoReasons.get(packageName) || `affected Cargo dependent ${packageName} (${cargoClosure.reasons.get(packageName)})`;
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
  return {
    full: false,
    docsOnly: false,
    tasks: orderTasks(allTaskNames, selected, cargoGraph),
    selected,
    decisions,
  };
}

function fullTaskOrder(cargoGraph, cargoTasks) {
  const order = [
    'repo:lines',
    'repo:boundaries',
    'repo:scripts',
    'contracts:build',
    'contracts:test',
    'web:lint',
    'web:test',
    'web:build',
    'server:lint',
    'server:test',
    'server:build',
    'integration:test',
  ];
  const cargoEdges = cargoGraph.internalEdges || new Map();
  const orderedPackages = topologicalPackages(new Set(cargoGraph.workspacePackages.keys()), cargoEdges);
  for (const packageName of orderedPackages) {
    order.push(`cargo:check:${packageName}`, `cargo:test:${packageName}`, `cargo:clippy:${packageName}`);
  }
  return order.filter((task) => TASK_COMMANDS[task] || cargoTasks.has(task));
}

function orderTasks(allTaskNames, selected, cargoGraph) {
  void allTaskNames;
  const order = fullTaskOrder(cargoGraph, cargoTaskDefinitions(cargoGraph)).filter((task) => selected.has(task));
  return order;
}

function taskCommand(task, cargoTasks) {
  if (TASK_COMMANDS[task]) return TASK_COMMANDS[task];
  return cargoTasks.get(task);
}

export function parseDiffNameStatus(output) {
  const paths = [];
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const status = parts[0];
    if (status.startsWith('R') || status.startsWith('C')) {
      if (parts[1]) paths.push(parts[1]);
      if (parts[2]) paths.push(parts[2]);
    } else if (parts[1]) {
      paths.push(parts[1]);
    }
  }
  return [...new Set(paths)];
}

function runGit(args, root) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error((result.stderr || result.error?.message || 'git command failed').trim());
  }
  return result.stdout;
}

export function changedPathsFromGit({ root, base, head, local }) {
  if (local) {
    const hasHead = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root, stdio: 'ignore' }).status === 0;
    const paths = new Set();
    if (hasHead) {
      const diff = runGit(['diff', '--name-status', '-M', 'HEAD'], root);
      for (const item of parseDiffNameStatus(diff)) paths.add(item);
    }
    const untracked = runGit(['ls-files', '--others', '--exclude-standard', '-z'], root);
    for (const item of untracked.split('\0')) if (item.trim()) paths.add(item);
    return { paths: [...paths], conservativeReason: null };
  }
  const baseCommit = runGit(['rev-parse', '--verify', `${base}^{commit}`], root).trim();
  const headCommit = runGit(['rev-parse', '--verify', `${head}^{commit}`], root).trim();
  const mergeBaseResult = spawnSync('git', ['merge-base', baseCommit, headCommit], {
    cwd: root,
    encoding: 'utf8',
  });
  if (mergeBaseResult.status !== 0) {
    return { paths: [], conservativeReason: `no merge-base between ${base} and ${head}` };
  }
  const mergeBase = mergeBaseResult.stdout.trim();
  const diff = runGit(['diff', '--name-status', '-M', mergeBase, headCommit], root);
  return { paths: parseDiffNameStatus(diff), conservativeReason: null };
}

function parseArgs(argv) {
  const options = { base: null, head: null, local: false, dryRun: false, run: false, root: process.cwd() };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--base' || arg === '--head' || arg === '--root') {
      const value = argv[index + 1];
      if (!value) throw new Error(`${arg} requires a value`);
      options[arg.slice(2)] = value;
      index += 1;
    } else if (arg === '--local') options.local = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--run') options.run = true;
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
  return options;
}

export function planFromRepository(options) {
  const root = path.resolve(options.root);
  const cargoGraph = loadCargoGraph(root);
  // Re-root cargo manifest paths relative to repository root for path classification.
  for (const pkg of cargoGraph.workspacePackages.values()) {
    pkg.manifest_path = path.resolve(pkg.manifest_path);
  }
  const tsGraph = loadTsGraph(root);
  let changed;
  if (options.conservativeReason) {
    changed = { paths: [], conservativeReason: options.conservativeReason };
  } else {
    changed = changedPathsFromGit({ root, base: options.base, head: options.head, local: options.local });
  }
  if (changed.conservativeReason) {
    const plan = planAffected({
      changedPaths: ['package.json'],
      cargoGraph,
      tsGraph,
      root,
    });
    plan.full = true;
    plan.docsOnly = false;
    for (const task of plan.tasks) {
      plan.selected.set(task, `conservative full verification: ${changed.conservativeReason}`);
    }
    plan.decisions = [{ path: '(git history)', kind: 'global', reason: changed.conservativeReason }];
    return plan;
  }
  return planAffected({ changedPaths: changed.paths, cargoGraph, tsGraph, root });
}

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
  let cargoGraph;
  try {
    const root = path.resolve(options.root);
    cargoGraph = loadCargoGraph(root);
    plan = planFromRepository(options);
  } catch (error) {
    console.error(`Affected planner failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  const cargoTasks = cargoTaskDefinitions(cargoGraph);
  if (plan.noChanges) {
    console.log('No changed paths; no tasks selected.');
  } else if (plan.docsOnly) {
    console.log('Only documentation paths changed; no build/test tasks selected.');
  } else if (plan.full) {
    console.log(`Full verification selected (${plan.selected.values().next().value || 'conservative fallback'})`);
  } else {
    console.log(`Affected plan: ${plan.tasks.length} task(s) selected`);
  }
  for (const task of plan.tasks) {
    const reason = String(plan.selected.get(task) || 'affected');
    console.log(`SELECT ${task}  # ${reason.length > 300 ? `${reason.slice(0, 300)}…` : reason}`);
  }
  if (!plan.full && !plan.docsOnly && !plan.noChanges) {
    const all = fullTaskOrder(cargoGraph, cargoTasks);
    for (const task of all) {
      if (!plan.selected.has(task)) console.log(`SKIP   ${task}  # not affected`);
    }
  }
  if (options.run) {
    for (const task of plan.tasks) {
      const def = taskCommand(task, cargoTasks);
      if (!def) continue;
      console.log(`RUN ${task}: ${def.cmd.join(' ')}`);
      const result = spawnSync(def.cmd[0], def.cmd.slice(1), {
        cwd: path.resolve(options.root, def.cwd),
        stdio: 'inherit',
        env: process.env,
      });
      if (result.error) {
        console.error(`Failed to start ${task}: ${result.error.message}`);
        process.exit(1);
      }
      if (result.status !== 0) process.exit(result.status ?? 1);
    }
  }
}
