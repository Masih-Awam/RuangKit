#!/usr/bin/env node
// Shared dependency graph discovery for boundary checks and affected planning.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SyntaxKind } from 'typescript/ast';
import { API } from 'typescript/sync';

export const TS_SOURCE_ROOTS = [
  'apps/web/src',
  'apps/web/test',
  'apps/server/src',
  'apps/server/test',
  'packages/contracts/src',
  'packages/contracts/test',
  'scripts',
  'vitest.config.ts',
  'apps/web/vite.config.ts',
];

export const TS_CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.mjs', '.cjs', '.js', '.jsx']);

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
  const internalDevEdges = new Map();
  const internalEdgesWithDev = new Map();
  for (const name of workspacePackages.keys()) {
    internalEdges.set(name, new Set());
    internalDevEdges.set(name, new Set());
    internalEdgesWithDev.set(name, new Set());
  }
  for (const [name, pkg] of workspacePackages.entries()) {
    for (const dep of pkg.dependencies || []) {
      const kind = dep.kind || 'normal';
      if (!workspacePackages.has(dep.name)) continue;
      internalEdgesWithDev.get(name).add(dep.name);
      if (kind === 'dev') {
        internalDevEdges.get(name).add(dep.name);
      } else {
        internalEdges.get(name).add(dep.name);
      }
    }
  }
  return {
    metadata,
    workspacePackages,
    internalEdges,
    internalDevEdges,
    internalEdgesWithDev,
  };
}

export function packageForPath(relativePath) {
  const normalized = relativePath.replace(/\\/g, '/');
  if (normalized.startsWith('apps/web/')) return '@ruangkit/web';
  if (normalized.startsWith('apps/server/')) return '@ruangkit/server';
  if (normalized.startsWith('packages/contracts/')) return '@ruangkit/contracts';
  if (normalized.startsWith('scripts/') || normalized === 'vitest.config.ts') return 'ruangkit';
  return null;
}

function listTsFiles(root, relativeRoot) {
  const absolute = path.join(root, relativeRoot);
  if (!fs.existsSync(absolute)) return [];
  const stat = fs.statSync(absolute);
  const results = [];
  const include = (full) => {
    const relative = path.relative(root, full).replace(/\\/g, '/');
    if (relative.endsWith('.d.ts') || !TS_CODE_EXTENSIONS.has(path.extname(relative))) return;
    results.push(relative);
  };
  if (stat.isFile()) {
    include(absolute);
    return results;
  }
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (['node_modules', 'dist', '.tsbuild', 'coverage', '.vite', 'target'].includes(entry.name)) continue;
        visit(full);
      } else if (entry.isFile()) {
        include(full);
      }
    }
  };
  visit(absolute);
  return results;
}

function literalText(node) {
  if (!node) return null;
  if (node.kind === SyntaxKind.StringLiteral || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral) {
    return node.text;
  }
  return null;
}

function collectFromAst(node, specifiers, unresolved) {
  const kind = node.kind;
  if (kind === SyntaxKind.ImportDeclaration) {
    const literal = literalText(node.moduleSpecifier);
    if (literal !== null) specifiers.add(literal);
    else unresolved.push({ kind: 'import-declaration', text: node.getText?.() ?? '' });
  } else if (kind === SyntaxKind.ExportDeclaration) {
    const literal = literalText(node.moduleSpecifier);
    if (literal !== null) specifiers.add(literal);
    else if (node.moduleSpecifier) unresolved.push({ kind: 'export-declaration', text: node.getText?.() ?? '' });
  } else if (kind === SyntaxKind.ImportEqualsDeclaration) {
    const reference = node.moduleReference;
    if (reference?.kind === SyntaxKind.ExternalModuleReference) {
      const literal = literalText(reference.expression);
      if (literal !== null) specifiers.add(literal);
      else unresolved.push({ kind: 'import-equals', text: node.getText?.() ?? '' });
    }
  } else if (kind === SyntaxKind.CallExpression) {
    const expression = node.expression;
    const isDynamicImport = expression?.kind === SyntaxKind.ImportKeyword;
    const isRequire = expression?.kind === SyntaxKind.Identifier && expression.text === 'require';
    if (isDynamicImport || isRequire) {
      const argument = node.arguments?.[0];
      const literal = literalText(argument);
      if (literal !== null) specifiers.add(literal);
      else {
        unresolved.push({
          kind: isDynamicImport ? 'dynamic-import' : 'require',
          text: node.getText?.() ?? '',
        });
      }
    }
  }
  if (typeof node.forEachChild === 'function') {
    node.forEachChild((child) => {
      collectFromAst(child, specifiers, unresolved);
    });
  }
}

export function analyzeModuleSpecifiers(fileName, text, api = null) {
  const ownedApi = api || new API();
  const specifiers = new Set();
  const unresolved = [];
  const retained = ownedApi.createSourceFile(path.resolve(fileName), text);
  try {
    collectFromAst(retained.sourceFile, specifiers, unresolved);
  } finally {
    retained.dispose();
    if (!api) ownedApi.close?.();
  }
  return { specifiers: [...specifiers], unresolved };
}

export function extractModuleSpecifiers(fileName, text) {
  return analyzeModuleSpecifiers(fileName, text).specifiers;
}

function resolveSpecifier(root, fromFile, specifier, fileSet) {
  if (specifier.startsWith('node:')) return { kind: 'node', name: specifier };
  if (specifier.startsWith('.')) {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.cjs`, `${base}/index.ts`, `${base}/index.tsx`]) {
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
  if (specifier.startsWith('@ruangkit/')) {
    const name = specifier.split('/').slice(0, 2).join('/');
    return { kind: 'package', name, specifier };
  }
  const packageName = specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0];
  return { kind: 'external', name: packageName };
}

export function loadTsGraph(root) {
  const files = [...new Set(TS_SOURCE_ROOTS.flatMap((relativeRoot) => listTsFiles(root, relativeRoot)))].sort();
  const fileSet = new Set(files);
  const importsByFile = new Map();
  const imports = [];
  const unresolvedDynamicImports = [];
  const externalImports = new Map();
  const api = new API();
  try {
    for (const file of files) {
      const text = fs.readFileSync(path.join(root, file), 'utf8');
      const analysis = analyzeModuleSpecifiers(path.join(root, file), text, api);
      for (const unresolved of analysis.unresolved) {
        unresolvedDynamicImports.push({ from: file, ...unresolved });
      }
      const resolved = [];
      for (const specifier of analysis.specifiers) {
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
  } finally {
    api.close?.();
  }
  return {
    files,
    fileSet,
    packageForPath,
    importsByFile,
    imports,
    unresolvedDynamicImports,
    externalImports,
  };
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
