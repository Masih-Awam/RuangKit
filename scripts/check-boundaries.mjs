#!/usr/bin/env node
// Enforces Cargo workspace edges, TypeScript package/feature boundaries,
// declared workspace dependencies and acyclic first-party import graphs.
// Exit status: 0 when compliant, 1 when any violation is found.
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

export const CARGO_FORBIDDEN_NORMAL = {
  'rk-domain': ['axum', 'rusqlite', 'rumqttc', 'reqwest', 'ratatui', 'crossterm', 'clap'],
  'rk-security': ['axum', 'rusqlite', 'rumqttc', 'reqwest', 'ratatui', 'clap'],
  'rk-storage': ['axum', 'rumqttc', 'reqwest', 'ratatui', 'clap'],
  'rk-adapter-zigbee': [
    'axum', 'rusqlite', 'rumqttc', 'reqwest', 'ratatui', 'clap',
    'rk-adapter-tuya-local', 'rk-adapter-tuya-cloud', 'rk-integration-ha',
  ],
  'rk-adapter-tuya-local': [
    'axum', 'rusqlite', 'rumqttc', 'reqwest', 'ratatui', 'clap',
    'rk-adapter-tuya-cloud', 'rk-integration-ha', 'rk-integration-northbound',
  ],
  'rk-adapter-tuya-cloud': [
    'axum', 'rusqlite', 'rumqttc', 'ratatui', 'clap',
    'rk-adapter-tuya-local', 'rk-integration-ha', 'rk-integration-northbound',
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

export function checkCargoBoundaries(graph) {
  const errors = [];
  const { workspacePackages, internalEdges } = graph;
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
  for (const [name, pkg] of workspacePackages.entries()) {
    const forbidden = new Set(CARGO_FORBIDDEN_NORMAL[name] || []);
    for (const dep of pkg.dependencies || []) {
      const kind = dep.kind || 'normal';
      if (kind === 'dev') continue;
      if (forbidden.has(dep.name)) {
        errors.push(`Cargo boundary: ${name} must not depend on ${dep.name} (${kind})`);
      }
    }
  }
  const normalized = new Map();
  for (const [name] of workspacePackages) normalized.set(name, new Set(internalEdges.get(name) || []));
  const cycle = findCycle(normalized);
  if (cycle) errors.push(`Cargo boundary: dependency cycle ${cycle.join(' -> ')}`);
  return errors;
}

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

export function checkTsBoundaries(graph, manifests = new Map()) {
  const errors = [];
  const edges = new Map(graph.files.map((file) => [file, new Set()]));
  for (const [from, targets] of graph.importsByFile.entries()) {
    for (const target of targets) {
      if (target) edges.get(from)?.add(target);
    }
  }
  for (const entry of graph.imports) {
    const { from, package: fromPackage, specifier, target } = entry;
    if (target.kind === 'unknown') {
      errors.push(`TS boundary: ${from} has unresolved import "${specifier}"`);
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
      if (from.startsWith('packages/contracts/') && !to.startsWith('packages/contracts/')) {
        errors.push(`TS boundary: contracts must stay neutral (${from} -> ${to})`);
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
      }
    }
  }
  const cycle = findCycle(edges);
  if (cycle) errors.push(`TS boundary: import cycle ${cycle.join(' -> ')}`);
  return errors;
}

export function checkWorkspaceBoundaries(root, options = {}) {
  const cargo = options.cargoGraph || loadCargoGraph(root);
  const ts = options.tsGraph || loadTsGraph(root);
  const manifests = options.manifests || packageManifests(root);
  return [...checkCargoBoundaries(cargo), ...checkTsBoundaries(ts, manifests)];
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
