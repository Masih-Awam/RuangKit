#!/usr/bin/env node
// Shared dependency graph discovery for boundary checks and affected planning.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createScanner, LanguageVariant, SyntaxKind } from 'typescript/ast';

export const TS_SOURCE_ROOTS = [
  'apps/web/src',
  'apps/web/test',
  'apps/server/src',
  'apps/server/test',
  'packages/contracts/src',
  'packages/contracts/test',
];

export function loadCargoGraph(root) {
  const manifest = path.join(root, 'ruangkit-core', 'Cargo.toml');
  const result = spawnSync(
    process.env.CARGO || 'cargo',
    ['metadata', '--locked', '--format-version', '1', '--manifest-path', manifest],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
  if (result.error) throw new Error(`Unable to run cargo metadata: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`cargo metadata failed: ${(result.stderr || '').trim()}`);
  }
  const metadata = JSON.parse(result.stdout);
  const workspaceIds = new Set(metadata.workspace_members);
  const workspacePackages = new Map(
    metadata.packages
      .filter((pkg) => workspaceIds.has(pkg.id))
      .map((pkg) => [pkg.name, pkg])
  );
  const internalEdges = new Map();
  const internalEdgesWithDev = new Map();
  for (const name of workspacePackages.keys()) {
    internalEdges.set(name, new Set());
    internalEdgesWithDev.set(name, new Set());
  }
  for (const [name, pkg] of workspacePackages.entries()) {
    for (const dep of pkg.dependencies || []) {
      const kind = dep.kind || 'normal';
      if (!workspacePackages.has(dep.name)) continue;
      internalEdgesWithDev.get(name).add(dep.name);
      if (kind !== 'dev') internalEdges.get(name).add(dep.name);
    }
  }
  return { metadata, workspacePackages, internalEdges, internalEdgesWithDev };
}

function packageForPath(relativePath) {
  const normalized = relativePath.replace(/\\/g, '/');
  if (normalized.startsWith('apps/web/')) return '@ruangkit/web';
  if (normalized.startsWith('apps/server/')) return '@ruangkit/server';
  if (normalized.startsWith('packages/contracts/')) return '@ruangkit/contracts';
  return null;
}

function listTsFiles(root, relativeRoot) {
  const absolute = path.join(root, relativeRoot);
  if (!fs.existsSync(absolute)) return [];
  const results = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (['node_modules', 'dist', '.tsbuild', 'coverage'].includes(entry.name)) continue;
        visit(full);
      } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
        results.push(path.relative(root, full).replace(/\\/g, '/'));
      }
    }
  };
  visit(absolute);
  return results;
}

export function extractModuleSpecifiers(fileName, text) {
  const specifiers = new Set();
  const scanner = createScanner(true, LanguageVariant.Standard, text);
  const tokens = [];
  const maxTokens = Math.max(16, text.length + 16);
  for (let step = 0; step < maxTokens; step += 1) {
    const kind = scanner.scan();
    if (kind === SyntaxKind.EndOfFileToken) {
      tokens.push({ kind, text: '' });
      break;
    }
    tokens.push({ kind, text: scanner.getTokenText() });
  }
  void fileName;
  const isLiteral = (token) =>
    token && (token.kind === SyntaxKind.StringLiteral || token.kind === SyntaxKind.NoSubstitutionTemplateLiteral);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === SyntaxKind.ImportKeyword) {
      const next = tokens[index + 1];
      if (!next) continue;
      if (next.kind === SyntaxKind.DotToken) continue;
      if (next.kind === SyntaxKind.OpenParenToken) {
        const argument = tokens[index + 2];
        if (isLiteral(argument)) specifiers.add(argument.text.slice(1, -1));
        continue;
      }
      for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
        const current = tokens[cursor];
        if (current.kind === SyntaxKind.SemicolonToken) break;
        if (current.kind === SyntaxKind.FromKeyword) {
          const literal = tokens[cursor + 1];
          if (isLiteral(literal)) specifiers.add(literal.text.slice(1, -1));
          break;
        }
        if (isLiteral(current)) {
          specifiers.add(current.text.slice(1, -1));
          break;
        }
        if (current.kind === SyntaxKind.EndOfFileToken) break;
      }
    } else if (token.kind === SyntaxKind.ExportKeyword) {
      for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
        const current = tokens[cursor];
        if (current.kind === SyntaxKind.SemicolonToken || current.kind === SyntaxKind.EndOfFileToken) break;
        if (current.kind === SyntaxKind.FromKeyword) {
          const literal = tokens[cursor + 1];
          if (isLiteral(literal)) specifiers.add(literal.text.slice(1, -1));
          break;
        }
        if (current.kind === SyntaxKind.OpenBraceToken) break;
        if (current.kind === SyntaxKind.EqualsToken) break;
        if (current.kind === SyntaxKind.ImportKeyword || current.kind === SyntaxKind.ExportKeyword) break;
      }
    }
  }
  return [...specifiers];
}

function resolveSpecifier(root, fromFile, specifier, fileSet) {
  if (specifier.startsWith('node:')) return { kind: 'node', name: specifier };
  if (specifier.startsWith('.')) {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
      if (fileSet.has(candidate)) return { kind: 'file', path: candidate };
    }
    if (fs.existsSync(path.join(root, base)) && fs.statSync(path.join(root, base)).isFile()) {
      return { kind: 'asset', path: base };
    }
    return { kind: 'unknown', specifier };
  }
  if (specifier.startsWith('@/')) {
    const base = path.posix.normalize(`apps/web/src/${specifier.slice(2)}`);
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
      if (fileSet.has(candidate)) return { kind: 'file', path: candidate };
    }
    if (fs.existsSync(path.join(root, base)) && fs.statSync(path.join(root, base)).isFile()) {
      return { kind: 'asset', path: base };
    }
    return { kind: 'unknown', specifier };
  }
  if (specifier === '@ruangkit/contracts') return { kind: 'package', name: specifier };
  const packageName = specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0];
  if (specifier.startsWith('@ruangkit/')) return { kind: 'package', name: packageName };
  return { kind: 'external', name: packageName };
}

export function loadTsGraph(root) {
  const files = TS_SOURCE_ROOTS.flatMap((relativeRoot) => listTsFiles(root, relativeRoot));
  const fileSet = new Set(files);
  const importsByFile = new Map();
  const imports = [];
  const externalImports = new Map();
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const specifiers = extractModuleSpecifiers(file, text);
    const resolved = [];
    for (const specifier of specifiers) {
      const target = resolveSpecifier(root, file, specifier, fileSet);
      const entry = { from: file, package: packageForPath(file), specifier, target };
      imports.push(entry);
      if (target.kind === 'file') resolved.push(target.path);
      else if (target.kind === 'unknown') resolved.push(null);
      if (target.kind === 'external' || target.kind === 'node') {
        const pkg = packageForPath(file);
        if (pkg) {
          if (!externalImports.has(pkg)) externalImports.set(pkg, new Set());
          if (target.kind === 'external') externalImports.get(pkg).add(target.name);
        }
      }
    }
    importsByFile.set(file, resolved);
  }
  return { files, fileSet, packageForPath, importsByFile, imports, externalImports };
}

export function packageManifests(root) {
  const manifests = new Map();
  for (const relative of [
    'package.json',
    'apps/web/package.json',
    'apps/server/package.json',
    'packages/contracts/package.json',
  ]) {
    const absolute = path.join(root, relative);
    if (fs.existsSync(absolute)) {
      const json = JSON.parse(fs.readFileSync(absolute, 'utf8'));
      manifests.set(json.name || relative, { path: relative, json });
    }
  }
  return manifests;
}
