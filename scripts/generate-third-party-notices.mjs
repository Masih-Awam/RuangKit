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

const RELEASE_CORE_TARGETS = [
  'x86_64-unknown-linux-musl',
  'aarch64-unknown-linux-musl',
  'x86_64-apple-darwin',
  'aarch64-apple-darwin',
  'x86_64-pc-windows-msvc',
  'aarch64-pc-windows-msvc',
];

const UNLICENSE_TEXT = `This is free and unencumbered software released into the public domain.

Anyone is free to copy, modify, publish, use, compile, sell, or
distribute this software, either in source code form or as a compiled
binary, for any purpose, commercial or non-commercial, and by any
means.

In jurisdictions that recognize copyright laws, the author or authors
of this software dedicate any and all copyright interest in the
software to the public domain. We make this dedication for the benefit
of the public at large and to the detriment of our heirs and
successors. We intend this dedication to be an overt act of
relinquishment in perpetuity of all present and future rights to this
software under copyright law.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS BE LIABLE FOR ANY CLAIM, DAMAGES OR
OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
OTHER DEALINGS IN THE SOFTWARE.`;

function renderMitText(copyrightHolder) {
  return `Copyright (c) ${copyrightHolder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;
}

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

function normalizeRepoUrl(repo) {
  if (!repo || typeof repo !== 'string') return '';
  return repo.trim().replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase();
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

function resolveWorkspaceLockKey(lockPackages, pkgName) {
  for (const [key, entry] of Object.entries(lockPackages)) {
    if (!key.includes('node_modules/') && entry && entry.name === pkgName) {
      return key;
    }
  }
  return null;
}

function resolveLicenseFilesWithFallback(root, { name, version, license, author, files, repoNorm, baseNote = null }, filesByRepo) {
  let resolvedFiles = files;
  let note = baseNote;

  if (resolvedFiles.length === 0 && repoNorm && filesByRepo.has(repoNorm)) {
    const sibling = filesByRepo.get(repoNorm);
    resolvedFiles = sibling.files;
    note = note
      ? `${note} License text resolved from same upstream repository package (${sibling.from}).`
      : `License text resolved from same upstream repository package (${sibling.from}).`;
  }

  if (resolvedFiles.length === 0 && license === 'Apache-2.0') {
    const apacheText = readApacheTermsText(root);
    if (apacheText) {
      resolvedFiles = [{ name: 'LICENSE-APACHE-2.0 (from repository LICENSE)', text: apacheText }];
    }
  }

  if (resolvedFiles.length === 0 && license === 'Unlicense') {
    resolvedFiles = [{ name: 'UNLICENSE (canonical public-domain dedication)', text: UNLICENSE_TEXT }];
  }

  if (resolvedFiles.length === 0 && license === 'MIT') {
    const holder = author || `${name} contributors`;
    resolvedFiles = [{ name: 'LICENSE-MIT (from package metadata)', text: renderMitText(holder) }];
  }

  if (resolvedFiles.length === 0) {
    throw new Error(`Missing upstream license text for shipped package ${name}@${version} (${license || 'UNKNOWN'})`);
  }

  return { resolvedFiles, note };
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
    if (lockPackages[workspaceKey]) {
      queue.push({ key: workspaceKey, scope, isWorkspace: true });
    }
  }

  while (queue.length > 0) {
    const { key, scope, isWorkspace } = queue.shift();
    let scopes = scopesByKey.get(key);
    if (!scopes) {
      scopes = new Set();
      scopesByKey.set(key, scopes);
    }
    if (scopes.has(scope)) continue;
    scopes.add(scope);

    const pkg = lockPackages[key];
    if (!pkg) continue;
    const runtimeDeps = {
      ...(pkg.dependencies || {}),
      ...(pkg.optionalDependencies || {}),
    };
    const peerDeps = pkg.peerDependencies || {};

    for (const depName of Object.keys(runtimeDeps).sort()) {
      if (depName.startsWith('@ruangkit/')) {
        const wsKey = resolveWorkspaceLockKey(lockPackages, depName);
        if (wsKey) queue.push({ key: wsKey, scope, isWorkspace: true });
        continue;
      }
      const childKey = resolveNpmLockKey(lockPackages, isWorkspace ? '' : key, depName);
      if (childKey) queue.push({ key: childKey, scope, isWorkspace: false });
    }

    for (const depName of Object.keys(peerDeps).sort()) {
      if (depName.startsWith('@types/')) continue;
      const childKey = resolveNpmLockKey(lockPackages, isWorkspace ? '' : key, depName);
      if (!childKey) continue;
      const pkgDir = path.join(root, childKey);
      if (!fs.existsSync(pkgDir)) continue;
      queue.push({ key: childKey, scope, isWorkspace: false });
    }
  }

  const filesByRepo = new Map();
  const entries = [];
  for (const [key, scopes] of scopesByKey.entries()) {
    if (!key.includes('node_modules/')) continue;
    const lockEntry = lockPackages[key] || {};
    const pkgDir = path.join(root, key);
    if (!fs.existsSync(pkgDir)) continue;
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    const pkgJson = fs.existsSync(pkgJsonPath) ? readJson(pkgJsonPath) : {};
    const name = pkgJson.name || key.replace(/^.*node_modules\//, '');
    const version = pkgJson.version || lockEntry.version || 'unknown';
    const rawLicense = pkgJson.license || lockEntry.license || 'UNKNOWN';
    const license = typeof rawLicense === 'object' ? JSON.stringify(rawLicense) : String(rawLicense);
    const author = formatAuthor(pkgJson.author);
    const repository = formatRepository(pkgJson.repository);
    const repoNorm = normalizeRepoUrl(repository);
    const files = collectLicenseFiles(pkgDir);
    if (repoNorm && files.length > 0 && !filesByRepo.has(repoNorm)) {
      filesByRepo.set(repoNorm, { from: `${name} ${version}`, files });
    }
    entries.push({ name, version, license, author, repository, scopes: [...scopes].sort().join(', '), files, repoNorm });
  }

  const items = entries.map((entry) => {
    const { resolvedFiles, note } = resolveLicenseFilesWithFallback(root, entry, filesByRepo);
    return {
      name: entry.name,
      version: entry.version,
      license: entry.license,
      author: entry.author,
      repository: entry.repository,
      scopes: entry.scopes,
      note,
      files: resolvedFiles,
    };
  });

  return items.sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`));
}

function collectLinkedPackagesFromMetadata(metadata) {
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
  return [...visited]
    .map((id) => pkgs.get(id))
    .filter((pkg) => pkg && (pkg.source !== null || pkg.name === 'rumqttc'));
}

function readApacheTermsText(root) {
  const licensePath = path.join(root, 'LICENSE');
  if (!fs.existsSync(licensePath)) return null;
  const full = fs.readFileSync(licensePath, 'utf8').replace(/\r\n/g, '\n');
  const endMarker = 'END OF TERMS AND CONDITIONS';
  const idx = full.indexOf(endMarker);
  return (idx === -1 ? full : full.slice(0, idx + endMarker.length)).trim();
}

export function collectCoreDependencies(root, cargoMetadataOverride = null) {
  const byKey = new Map();
  if (cargoMetadataOverride) {
    for (const pkg of collectLinkedPackagesFromMetadata(cargoMetadataOverride)) {
      byKey.set(`${pkg.name}@${pkg.version}`, pkg);
    }
  } else {
    for (const triple of RELEASE_CORE_TARGETS) {
      const metadata = JSON.parse(
        execFileSync(
          'cargo',
          [
            'metadata',
            '--manifest-path',
            path.join(root, 'ruangkit-core/Cargo.toml'),
            '--locked',
            '--format-version',
            '1',
            '--filter-platform',
            triple,
          ],
          { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
        )
      );
      for (const pkg of collectLinkedPackagesFromMetadata(metadata)) {
        byKey.set(`${pkg.name}@${pkg.version}`, pkg);
      }
    }
  }

  const filesByRepo = new Map();
  const entries = [];
  for (const pkg of byKey.values()) {
    const crateDir = path.dirname(pkg.manifest_path);
    const files = collectLicenseFiles(crateDir);
    const repoNorm = normalizeRepoUrl(pkg.repository);
    if (repoNorm && files.length > 0 && !filesByRepo.has(repoNorm)) {
      filesByRepo.set(repoNorm, { from: `${pkg.name} ${pkg.version}`, files });
    }
    entries.push({ pkg, files, repoNorm });
  }

  const items = [];
  for (const { pkg, files, repoNorm } of entries) {
    const baseNote =
      pkg.name === 'rumqttc'
        ? 'Vendored at ruangkit-core/vendor/rumqttc/ with RuangKit modifications marked in Cargo.toml, src/lib.rs, src/eventloop.rs, and src/tls.rs.'
        : null;
    const author = Array.isArray(pkg.authors) && pkg.authors.length > 0 ? pkg.authors.join(', ') : null;
    const { resolvedFiles, note } = resolveLicenseFilesWithFallback(
      root,
      {
        name: pkg.name,
        version: pkg.version,
        license: pkg.license || 'UNKNOWN',
        author,
        files,
        repoNorm,
        baseNote,
      },
      filesByRepo
    );

    items.push({
      name: pkg.name,
      version: pkg.version,
      license: pkg.license || 'UNKNOWN',
      author,
      repository: pkg.repository || null,
      note,
      files: resolvedFiles,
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
      lines.push(`[Declared SPDX license: ${item.license}]`);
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
