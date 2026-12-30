#!/usr/bin/env node
// Enforces Cargo workspace edges, TypeScript package/feature boundaries,
// declared workspace dependencies and acyclic first-party graphs.
// Exit status: 0 when compliant, 1 when any violation is found.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadCargoGraph,
  loadTsGraph,
  packageManifests,
} from './lib/project-graph.mjs';

export const CARGO_ALLOWED_INTERNAL = {
  'ruangkit-core': '*',
  'rk-domain': [],
  'rk-security': [],
  'rk-storage': ['rk-domain', 'rk-security', 'rk-adapter-zigbee'],
  'rk-adapter-tuya-local': [],
  'rk-adapter-tuya-cloud': [],
  'rk-adapter-zigbee': ['rk-domain'],
  'rk-mqtt': [],
  'rk-integration-ha': ['rk-domain'],
  'rk-application': ['rk-domain'],
  'rk-integration-northbound': [
    'rk-domain',
    'rk-storage',
    'rk-mqtt',
    'rk-integration-ha',
    'rk-application',
  ],
};

// Test-only dependencies are intentionally allowlisted per crate. New test
// dependencies (including new internal dev edges) must be reviewed explicitly.
export const CARGO_ALLOWED_DEV = {
  'ruangkit-core': ['http-body-util', 'tokio-test'],
  'rk-domain': [],
  'rk-security': [],
  'rk-storage': ['tempfile'],
  'rk-adapter-tuya-local': [],
  'rk-adapter-tuya-cloud': [],
  'rk-adapter-zigbee': [],
  'rk-mqtt': [],
  'rk-integration-ha': [],
  'rk-application': ['rk-storage', 'rusqlite', 'secrecy', 'serde_json', 'tokio'],
  'rk-integration-northbound': [],
};

export const CARGO_FORBIDDEN_NORMAL = {
  'rk-domain': ['axum', 'rusqlite', 'rumqttc', 'reqwest', 'ratatui', 'crossterm', 'clap'],
  'rk-security': ['axum', 'rusqlite', 'rumqttc', 'reqwest', 'ratatui', 'clap'],
  'rk-storage': ['axum', 'rumqttc', 'reqwest', 'ratatui', 'clap'],
  'rk-adapter-tuya-local': [
    'axum', 'rusqlite', 'rumqttc', 'reqwest', 'ratatui', 'clap',
    'rk-adapter-tuya-cloud', 'rk-integration-ha', 'rk-integration-northbound',
  ],
  'rk-adapter-tuya-cloud': [
    'axum', 'rusqlite', 'rumqttc', 'ratatui', 'clap',
    'rk-adapter-tuya-local', 'rk-integration-ha', 'rk-integration-northbound',
  ],
  'rk-adapter-zigbee': [
    'axum', 'rusqlite', 'rumqttc', 'reqwest', 'ratatui', 'clap',
    'rk-adapter-tuya-local', 'rk-adapter-tuya-cloud', 'rk-integration-ha', 'rk-integration-northbound',
  ],
  'rk-mqtt': ['axum', 'rusqlite', 'ratatui', 'clap'],
  'rk-integration-ha': [
    'axum', 'rusqlite', 'rumqttc', 'reqwest', 'ratatui', 'clap',
    'rk-storage', 'rk-adapter-tuya-local', 'rk-adapter-tuya-cloud',
  ],
  'rk-application': [
    'axum', 'rusqlite', 'rumqttc', 'reqwest', 'ratatui', 'crossterm', 'clap',
    'rk-storage', 'rk-adapter-tuya-local', 'rk-adapter-tuya-cloud',
  ],
  'rk-integration-northbound': ['axum', 'ratatui', 'clap'],
};

export const TS_WORKSPACE_PACKAGES = {
  '@ruangkit/contracts': { dir: 'packages/contracts', allowedDeps: [] },
  '@ruangkit/web': { dir: 'apps/web', allowedDeps: ['@ruangkit/contracts'] },
  '@ruangkit/server': { dir: 'apps/server', allowedDeps: ['@ruangkit/contracts'] },
  'ruangkit': { dir: '.', allowedDeps: ['@ruangkit/contracts', '@ruangkit/web', '@ruangkit/server'] },
};

const WEB_FEATURE_RE = /^apps\/web\/src\/features\/([^/]+)\//;
const SERVER_FEATURE_RE = /^apps\/server\/src\/features\/([^/]+)\//;
const SERVER_ALLOWED_FEATURE_EDGES = new Set([
  'auth->workspace',
  'core->auth',
  'core->telemetry',
  'integrations->telemetry',
  'workspace->automations',
  'workspace->core',
  'workspace->devices',
  'workspace->integrations',
  'workspace->presentation',
  'workspace->settings',
  'workspace->telemetry',
]);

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

function reachableNormalBuildPackages(metadata, fromPackageId) {
  const nodesById = new Map((metadata.resolve?.nodes || []).map((node) => [node.id, node]));
  const packageNameById = new Map((metadata.packages || []).map((pkg) => [pkg.id, pkg.name]));
  const visited = new Set();
  const queue = [fromPackageId];
  const reachable = new Set();
  while (queue.length > 0) {
    const id = queue.shift();
    if (visited.has(id)) continue;
    visited.add(id);
    const node = nodesById.get(id);
    if (!node) continue;
    for (const dep of node.deps || []) {
      const depKinds = dep.dep_kinds || [{ kind: null, target: null }];
      const isNormalOrBuild = depKinds.some((entry) => (entry.kind || 'normal') !== 'dev');
      if (!isNormalOrBuild) continue;
      const depId = typeof dep === 'string' ? dep : dep.pkg;
      const depName = packageNameById.get(depId) || dep.name;
      if (depName && depId !== fromPackageId) reachable.add(depName);
      if (depId && !visited.has(depId)) queue.push(depId);
    }
  }
  return reachable;
}

export function checkCargoBoundaries(graph) {
  const errors = [];
  const { workspacePackages, internalEdges, internalDevEdges, metadata } = graph;
  const devEdges = internalDevEdges || new Map();
  for (const name of workspacePackages.keys()) {
    if (!(name in CARGO_ALLOWED_INTERNAL)) {
      errors.push(`Cargo boundary: unknown workspace member "${name}" (not in explicit edge policy)`);
    }
  }
  for (const [from, targets] of internalEdges.entries()) {
    const allowed = CARGO_ALLOWED_INTERNAL[from];
    if (!allowed) continue;
    for (const to of targets) {
      if (!(to in CARGO_ALLOWED_INTERNAL)) {
        errors.push(`Cargo boundary: ${from} -> ${to} references unknown crate edge`);
        continue;
      }
      if (allowed !== '*' && !allowed.includes(to)) {
        errors.push(`Cargo boundary: prohibited edge ${from} -> ${to}`);
      }
    }
  }
  for (const [from, targets] of devEdges.entries()) {
    const allowed = CARGO_ALLOWED_DEV[from];
    if (!allowed) continue;
    for (const to of targets) {
      if (!allowed.includes(to) || !(to in CARGO_ALLOWED_INTERNAL)) {
        errors.push(`Cargo boundary: prohibited dev edge ${from} -> ${to}`);
      }
    }
  }
  for (const [name, pkg] of workspacePackages.entries()) {
    const forbidden = new Set(CARGO_FORBIDDEN_NORMAL[name] || []);
    const allowedDev = new Set(CARGO_ALLOWED_DEV[name] || []);
    for (const dep of pkg.dependencies || []) {
      const kind = dep.kind || 'normal';
      if (kind === 'dev') {
        if (!allowedDev.has(dep.name)) {
          errors.push(`Cargo boundary: unapproved dev dependency ${name} -> ${dep.name}`);
        }
      } else if (forbidden.has(dep.name)) {
        errors.push(`Cargo boundary: ${name} must not depend on ${dep.name} (${kind})`);
      }
    }
    if (forbidden.size > 0 && metadata?.resolve && pkg.id) {
      const reachable = reachableNormalBuildPackages(metadata, pkg.id);
      for (const forbiddenName of forbidden) {
        if (reachable.has(forbiddenName)) {
          errors.push(`Cargo boundary: ${name} transitively depends on forbidden crate ${forbiddenName}`);
        }
      }
    }
  }
  const normalized = new Map();
  for (const [name] of workspacePackages) {
    normalized.set(name, new Set([...(internalEdges.get(name) || []), ...(devEdges.get(name) || [])]));
  }
  const cycle = findCycle(normalized);
  if (cycle) errors.push(`Cargo boundary: dependency cycle ${cycle.join(' -> ')}`);
  return errors;
}

function tsconfigPackageName(configPath, root) {
  const relative = path.relative(root, configPath).replace(/\\/g, '/');
  for (const [name, info] of Object.entries(TS_WORKSPACE_PACKAGES)) {
    if (info.dir === '.') {
      if (!relative.includes('/')) return name;
    } else if (relative === `${info.dir}/tsconfig.json` || relative.startsWith(`${info.dir}/`)) {
      return name;
    }
  }
  return null;
}

function loadPackageReferenceEdges(root) {
  const edges = new Map();
  const errors = [];
  const configs = [
    'tsconfig.json',
    'apps/web/tsconfig.json',
    'apps/server/tsconfig.json',
    'packages/contracts/tsconfig.json',
  ];
  for (const relative of configs) {
    const absolute = path.join(root, relative);
    if (!fs.existsSync(absolute)) continue;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(absolute, 'utf8'));
    } catch (error) {
      errors.push(`TS boundary: invalid tsconfig JSON ${relative}: ${error.message}`);
      continue;
    }
    const fromPackage = tsconfigPackageName(absolute, root);
    if (!fromPackage) {
      errors.push(`TS boundary: unknown package owner for ${relative}`);
      continue;
    }
    if (!edges.has(fromPackage)) edges.set(fromPackage, new Set());
    for (const reference of parsed.references || []) {
      if (!reference || typeof reference.path !== 'string') {
        errors.push(`TS boundary: invalid project reference in ${relative}`);
        continue;
      }
      const targetConfig = path.resolve(path.dirname(absolute), reference.path);
      const targetPackage = tsconfigPackageName(targetConfig, root);
      if (!targetPackage) {
        errors.push(`TS boundary: unknown project reference ${relative} -> ${reference.path}`);
        continue;
      }
      edges.get(fromPackage).add(targetPackage);
    }
  }
  return { edges, errors };
}

export function checkTsBoundaries(graph, manifests = new Map(), options = {}) {
  const root = options.root || process.cwd();
  const errors = [];
  const edges = new Map(graph.files.map((file) => [file, new Set()]));
  const packageEdges = new Map();
  for (const packageName of Object.keys(TS_WORKSPACE_PACKAGES)) packageEdges.set(packageName, new Set());
  for (const [from, targets] of graph.importsByFile.entries()) {
    for (const target of targets) {
      if (target) edges.get(from)?.add(target);
    }
  }
  for (const unresolved of graph.unresolvedDynamicImports || []) {
    errors.push(
      `TS boundary: ${unresolved.from} has non-literal ${unresolved.kind} target (${unresolved.text || 'unresolved'}); use a static literal or explicit module boundary`
    );
  }
  for (const entry of graph.imports) {
    const { from, package: fromPackage, specifier, target } = entry;
    if (!fromPackage) {
      errors.push(`TS boundary: unknown package owner for ${from}`);
    }
    if (target.kind === 'unknown') {
      errors.push(`TS boundary: ${from} has unresolved import "${specifier}"`);
      continue;
    }
    if (target.kind === 'package') {
      const packageName = target.name;
      const policy = TS_WORKSPACE_PACKAGES[packageName];
      if (!policy) {
        errors.push(`TS boundary: ${from} imports unknown workspace package "${packageName}"`);
        continue;
      }
      if (specifier !== packageName) {
        errors.push(`TS boundary: ${from} imports unsupported workspace package subpath "${specifier}"`);
      }
      const allowed = TS_WORKSPACE_PACKAGES[fromPackage]?.allowedDeps || [];
      if (fromPackage && !allowed.includes(packageName)) {
        errors.push(`TS boundary: prohibited workspace package edge ${fromPackage} -> ${packageName} (${from})`);
      }
      const manifest = manifests.get(fromPackage);
      const declared = new Set([
        ...Object.keys(manifest?.json.dependencies || {}),
        ...Object.keys(manifest?.json.devDependencies || {}),
      ]);
      if (!declared.has(packageName)) {
        errors.push(`TS boundary: ${fromPackage} imports undeclared workspace dependency "${packageName}"`);
      }
      if (fromPackage) packageEdges.get(fromPackage)?.add(packageName);
      continue;
    }
    if (target.kind === 'file') {
      const to = target.path;
      if (from.startsWith('apps/web/') && to.startsWith('apps/server/')) {
        errors.push(`TS boundary: web must not import server (${from} -> ${to})`);
      }
      if (from.startsWith('apps/server/') && to.startsWith('apps/web/')) {
        errors.push(`TS boundary: server must not import web (${from} -> ${to})`);
      }
      if (from.startsWith('apps/web/') || from.startsWith('apps/server/')) {
        if (to.startsWith('scripts/') || to === 'vitest.config.ts') {
          errors.push(`TS boundary: app package must not import root tooling ${to} (${from})`);
        }
      }
      if (from.startsWith('packages/contracts/') && !to.startsWith('packages/contracts/')) {
        errors.push(`TS boundary: contracts must stay neutral (${from} -> ${to})`);
      }
      if (!from.startsWith('packages/contracts/') && to.startsWith('packages/contracts/')) {
        errors.push(`TS boundary: ${from} imports contracts internals directly (${to}); use @ruangkit/contracts`);
      }
      if (from.startsWith('apps/server/src/domain/') &&
          !to.startsWith('apps/server/src/domain/') &&
          !to.startsWith('packages/contracts/')) {
        errors.push(`TS boundary: server domain must not import implementations (${from} -> ${to})`);
      }
      const webFrom = from.match(WEB_FEATURE_RE);
      const webTo = to.match(WEB_FEATURE_RE);
      if (webFrom && webTo && webFrom[1] !== webTo[1]) {
        errors.push(`TS boundary: web feature "${webFrom[1]}" deep-imports "${webTo[1]}" (${from} -> ${to})`);
      }
      const serverFrom = from.match(SERVER_FEATURE_RE);
      const serverTo = to.match(SERVER_FEATURE_RE);
      if (serverFrom && serverTo && serverFrom[1] !== serverTo[1]) {
        const edge = `${serverFrom[1]}->${serverTo[1]}`;
        if (!SERVER_ALLOWED_FEATURE_EDGES.has(edge)) {
          errors.push(`TS boundary: prohibited server feature edge ${edge} (${from} -> ${to})`);
        }
      }
      const targetPackage = TS_WORKSPACE_PACKAGES[graph.packageForPath(to)] ? graph.packageForPath(to) : null;
      if (fromPackage && targetPackage && fromPackage !== targetPackage) {
        packageEdges.get(fromPackage)?.add(targetPackage);
      }
    }
    if (from.startsWith('packages/contracts/src/')) {
      if (target.kind === 'node') {
        errors.push(`TS boundary: contracts must not import Node-only module "${specifier}" (${from})`);
      }
      if (target.kind === 'external' || (target.kind === 'package' && target.name !== '@ruangkit/contracts')) {
        errors.push(`TS boundary: contracts must not import external package "${specifier}" (${from})`);
      }
    }
  }
  for (const [fromPackage, externals] of graph.externalImports.entries()) {
    const manifest = manifests.get(fromPackage);
    if (!manifest) {
      errors.push(`TS boundary: no package manifest found for ${fromPackage}`);
      continue;
    }
    const declared = new Set([
      ...Object.keys(manifest.json.dependencies || {}),
      ...Object.keys(manifest.json.devDependencies || {}),
    ]);
    for (const name of externals) {
      if (!declared.has(name)) {
        errors.push(`TS boundary: ${fromPackage} imports undeclared dependency "${name}"`);
      }
    }
  }
  for (const [name, manifest] of manifests.entries()) {
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const [dep, version] of Object.entries(manifest.json[section] || {})) {
        if (String(version).startsWith('workspace:')) {
          errors.push(`TS boundary: ${name} uses unsupported workspace protocol for ${dep}`);
        }
        if (dep.startsWith('@ruangkit/')) {
          if (!TS_WORKSPACE_PACKAGES[dep]) {
            errors.push(`TS boundary: ${name} declares unknown workspace dependency "${dep}"`);
          } else if (packageEdges.has(name)) {
            packageEdges.get(name).add(dep);
          }
        }
      }
    }
  }
  const references = loadPackageReferenceEdges(root);
  errors.push(...references.errors);
  for (const [fromPackage, targets] of references.edges.entries()) {
    if (!packageEdges.has(fromPackage)) packageEdges.set(fromPackage, new Set());
    for (const target of targets) packageEdges.get(fromPackage).add(target);
  }
  const packageCycle = findCycle(packageEdges);
  if (packageCycle) {
    errors.push(`TS boundary: package-level dependency cycle ${packageCycle.join(' -> ')}`);
  }
  const cycle = findCycle(edges);
  if (cycle) errors.push(`TS boundary: import cycle ${cycle.join(' -> ')}`);
  return errors;
}

export function checkWorkspaceBoundaries(root, options = {}) {
  const cargo = options.cargoGraph || loadCargoGraph(root);
  const ts = options.tsGraph || loadTsGraph(root);
  const manifests = options.manifests || packageManifests(root);
  return [
    ...checkCargoBoundaries(cargo),
    ...checkTsBoundaries(ts, manifests, { root }),
  ];
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = process.cwd();
  let errors;
  try {
    errors = checkWorkspaceBoundaries(root);
  } catch (error) {
    console.error(`Boundary check failed to build project graph: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  for (const error of errors) console.error(error);
  if (errors.length > 0) {
    console.error(`Boundary check failed: ${errors.length} violation(s).`);
    process.exit(1);
  }
  console.log('Boundary check passed: Cargo and TypeScript dependency rules are satisfied.');
}
