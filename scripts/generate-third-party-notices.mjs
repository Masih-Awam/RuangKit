#!/usr/bin/env node
// Generates deterministic third-party license and notice bundles for shipped
// App (ruangkit-server + bundled @ruangkit/web) and Core (ruangkit-core) artifacts.
//
// Usage:
//   node scripts/generate-third-party-notices.mjs --target app --out <path> [--root <dir>]
//   node scripts/generate-third-party-notices.mjs --target core --out <path> [--root <dir>]

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LICENSE_FILE_PATTERN = /^(license|licence|copying|notice)(?:[._-].*)?$/i;
const SEPARATOR = '='.repeat(80);

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function collectLicenseFiles(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && LICENSE_FILE_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({
      name,
      text: fs.readFileSync(path.join(dir, name), 'utf8').replace(/\r\n/g, '\n').trimEnd(),
    }));
}

function formatRepository(repo) {
  if (!repo) return null;
  if (typeof repo === 'string') return repo;
  if (typeof repo === 'object' && typeof repo.url === 'string') return repo.url;
  return null;
}

function formatAuthor(author) {
  if (!author) return null;
  if (typeof author === 'string') return author;
  if (typeof author === 'object' && author.name) {
    return author.email ? `${author.name} <${author.email}>` : author.name;
  }
  return null;
}

function resolveNpmLockKey(lockPackages, parentKey, depName) {
  const parts = parentKey ? parentKey.split('/node_modules/') : [];
  for (let i = parts.length; i >= 0; i -= 1) {
    const prefix = i === 0 ? '' : `${parts.slice(0, i).join('/node_modules/')}/`;
    const candidate = `${prefix}node_modules/${depName}`;
    if (Object.prototype.hasOwnProperty.call(lockPackages, candidate)) {
      return candidate;
    }
  }
  const topCandidate = `node_modules/${depName}`;
  return Object.prototype.hasOwnProperty.call(lockPackages, topCandidate) ? topCandidate : null;
}

export function collectAppDependencies(root) {
  const lockPath = path.join(root, 'package-lock.json');
  const lock = readJson(lockPath);
  const lockPackages = lock.packages || {};
  const scopesByKey = new Map();
  const queue = [];

  for (const [workspaceKey, scope] of [
    ['apps/server', 'server'],
    ['apps/web', 'web'],
  ]) {
    const ws = lockPackages[workspaceKey];
    if (!ws) continue;
    const deps = { ...(ws.dependencies || {}), ...(ws.optionalDependencies || {}) };
    for (const depName of Object.keys(deps).sort()) {
      if (depName.startsWith('@ruangkit/')) continue;
      const key = resolveNpmLockKey(lockPackages, workspaceKey, depName);
      if (key) queue.push({ key, scope });
    }
  }

  while (queue.length > 0) {
    const { key, scope } = queue.shift();
    let scopes = scopesByKey.get(key);
    const isNew = !scopes;
    if (!scopes) {
      scopes = new Set();
      scopesByKey.set(key, scopes);
    }
    if (scopes.has(scope)) continue;
    scopes.add(scope);
    if (!isNew) {
      // Already queued children for this key; still propagate new scope to children.
    }
    const pkg = lockPackages[key];
    if (!pkg) continue;
    const deps = { ...(pkg.dependencies || {}), ...(pkg.optionalDependencies || {}) };
    for (const depName of Object.keys(deps).sort()) {
      const childKey = resolveNpmLockKey(lockPackages, key, depName);
      if (childKey) queue.push({ key: childKey, scope });
    }
  }

  const items = [];
  for (const [key, scopes] of scopesByKey.entries()) {
    const lockEntry = lockPackages[key] || {};
    const pkgDir = path.join(root, key);
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    const pkgJson = fs.existsSync(pkgJsonPath) ? readJson(pkgJsonPath) : {};
    const name = pkgJson.name || key.replace(/^.*node_modules\//, '');
    const version = pkgJson.version || lockEntry.version || 'unknown';
    const license = pkgJson.license || lockEntry.license || 'UNKNOWN';
    items.push({
      name,
      version,
      license: typeof license === 'object' ? JSON.stringify(license) : String(license),
      author: formatAuthor(pkgJson.author),
      repository: formatRepository(pkgJson.repository),
      scopes: [...scopes].sort().join(', '),
      files: collectLicenseFiles(pkgDir),
    });
  }

  return items.sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`));
}

export function collectCoreDependencies(root, cargoMetadataOverride = null) {
  const metadata =
    cargoMetadataOverride ||
    JSON.parse(
      execFileSync(
        'cargo',
        [
          'metadata',
          '--manifest-path',
          path.join(root, 'ruangkit-core/Cargo.toml'),
          '--locked',
          '--format-version',
          '1',
        ],
        { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
      )
    );

  const pkgs = new Map((metadata.packages || []).map((pkg) => [pkg.id, pkg]));
  const nodes = new Map(((metadata.resolve && metadata.resolve.nodes) || []).map((n) => [n.id, n]));
  const rootId =
    (metadata.resolve && metadata.resolve.root) ||
    (metadata.workspace_members || []).find((id) => pkgs.get(id)?.name === 'ruangkit-core');
  if (!rootId) {
    throw new Error('Could not locate ruangkit-core root package in cargo metadata.');
  }

  const visited = new Set();
  const queue = [rootId];
  while (queue.length > 0) {
    const id = queue.shift();
    if (visited.has(id)) continue;
    visited.add(id);
    const node = nodes.get(id);
    if (!node) continue;
    for (const dep of node.deps || []) {
      const isLinked = (dep.dep_kinds || []).some((k) => k.kind === null);
      if (isLinked && !visited.has(dep.pkg)) {
        queue.push(dep.pkg);
      }
    }
  }

  const items = [];
  for (const id of visited) {
    const pkg = pkgs.get(id);
    if (!pkg) continue;
    if (pkg.source === null && pkg.name !== 'rumqttc') continue;
    const crateDir = path.dirname(pkg.manifest_path);
    const note =
      pkg.name === 'rumqttc'
        ? 'Vendored at ruangkit-core/vendor/rumqttc/ with RuangKit modifications marked in Cargo.toml, src/lib.rs, src/eventloop.rs, and src/tls.rs.'
        : null;
    items.push({
      name: pkg.name,
      version: pkg.version,
      license: pkg.license || 'UNKNOWN',
      author: Array.isArray(pkg.authors) && pkg.authors.length > 0 ? pkg.authors.join(', ') : null,
      repository: pkg.repository || null,
      note,
      files: collectLicenseFiles(crateDir),
    });
  }

  return items.sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`));
}

export function renderNoticesBundle(target, items) {
  const title =
    target === 'app'
      ? 'RuangKit App (ruangkit-server & @ruangkit/web) Third-Party Notices'
      : 'RuangKit Core (ruangkit-core) Third-Party Notices';
  const lines = [
    title,
    `Total third-party packages: ${items.length}`,
    'First-party RuangKit code is licensed under Apache-2.0 (see LICENSE and NOTICE).',
    'Upstream dependencies retain their respective licenses and copyright notices below.',
    '',
  ];

  for (const item of items) {
    lines.push(SEPARATOR);
    lines.push(`Package: ${item.name} ${item.version}`);
    lines.push(`License: ${item.license}`);
    if (item.scopes) lines.push(`Shipped In: ${item.scopes}`);
    if (item.author) lines.push(`Author: ${item.author}`);
    if (item.repository) lines.push(`Repository: ${item.repository}`);
    if (item.note) lines.push(`Note: ${item.note}`);
    if (item.files.length === 0) {
      lines.push('');
      lines.push(
        `[No separate LICENSE/NOTICE file included in upstream package archive; distributed under declared SPDX license: ${item.license}]`
      );
    } else {
      for (const file of item.files) {
        lines.push('');
        lines.push(`--- ${file.name} ---`);
        lines.push(file.text);
      }
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  const options = { target: '', out: '', root: process.cwd() };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (arg === '--target' && value) {
      options.target = value;
      i += 1;
    } else if (arg === '--out' && value) {
      options.out = value;
      i += 1;
    } else if (arg === '--root' && value) {
      options.root = path.resolve(value);
      i += 1;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  if (!['app', 'core'].includes(options.target)) {
    throw new Error('--target must be "app" or "core"');
  }
  if (!options.out) {
    throw new Error('--out <path> is required');
  }
  return options;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const options = parseArgs(process.argv.slice(2));
  const items =
    options.target === 'app'
      ? collectAppDependencies(options.root)
      : collectCoreDependencies(options.root);
  const content = renderNoticesBundle(options.target, items);
  const outPath = path.resolve(options.root, options.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, content, 'utf8');
  console.log(`Generated ${options.target} third-party notices (${items.length} packages) -> ${options.out}`);
}
