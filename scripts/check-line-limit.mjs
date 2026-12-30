#!/usr/bin/env node
// Enforces the repository 800-physical-line cap for first-party,
// hand-maintained source and test files (see AGENTS.md).
//
// Usage: node scripts/check-line-limit.mjs [--root <path>]
// Exit status: 0 when compliant, 1 when any violation is found.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_LINES = 800;

const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.rs',
  '.go',
  '.py',
  '.sh',
  '.ps1',
  '.bat',
  '.cmd',
  '.css',
  '.scss',
  '.html',
  '.sql',
]);

// Declarative data, documentation, assets, lockfiles, generated bundles,
// dependency/vendor trees and explicit documented exceptions (none currently).
const EXCLUDED_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.csv',
  '.lock',
  '.map',
  '.snap',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.wasm',
]);

const EXCLUDED_DIRECTORY_SEGMENTS = new Set([
  '.git',
  'node_modules',
  'vendor',
  'target',
  'dist',
  'build',
  'coverage',
  '.vite',
  '.tsbuild',
  '.next',
  '.cache',
]);

const EXCLUDED_BASENAMES = new Set([
  'package-lock.json',
  'bun.lock',
  'bun.lockb',
  'yarn.lock',
  'pnpm-lock.yaml',
  'cargo.lock',
]);

/** Count physical lines with no phantom line for a trailing newline. */
export function countLines(text) {
  if (text === '') return 0;
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

export function isExcludedPath(relativePath) {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
  const segments = normalized.split('/').filter(Boolean);
  const basename = (segments[segments.length - 1] ?? '').toLowerCase();
  const extension = path.posix.extname(basename);
  if (EXCLUDED_BASENAMES.has(basename)) return true;
  if (basename.endsWith('.min.js') || basename.endsWith('.min.css')) return true;
  if (segments.some((segment) => EXCLUDED_DIRECTORY_SEGMENTS.has(segment))) return true;
  if (EXCLUDED_EXTENSIONS.has(extension)) return true;
  if (!SOURCE_EXTENSIONS.has(extension)) return true;
  return false;
}

export function checkEntries(entries, limit = MAX_LINES) {
  const violations = [];
  for (const entry of entries) {
    if (isExcludedPath(entry.path)) continue;
    const count = countLines(entry.text);
    if (count > limit) {
      violations.push({ path: entry.path, lines: count });
    }
  }
  return violations.sort((a, b) => a.path.localeCompare(b.path));
}

export function listRepositoryFiles(root) {
  try {
    const output = execFileSync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    return output
      .split('\0')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .filter((entry) => fs.existsSync(path.join(root, entry)));
  } catch {
    return walkFiles(root, '');
  }
}

function walkFiles(root, relative) {
  const result = [];
  const absolute = path.join(root, relative);
  let entries;
  try {
    entries = fs.readdirSync(absolute, { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of entries) {
    if (EXCLUDED_DIRECTORY_SEGMENTS.has(entry.name)) continue;
    const next = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      result.push(...walkFiles(root, next));
    } else if (entry.isFile()) {
      result.push(next);
    }
  }
  return result;
}

export function checkRepository(root = process.cwd(), limit = MAX_LINES) {
  const files = listRepositoryFiles(root);
  const entries = [];
  for (const relative of files) {
    if (isExcludedPath(relative)) continue;
    try {
      entries.push({
        path: relative,
        text: fs.readFileSync(path.join(root, relative), 'utf8'),
      });
    } catch {
      // Skip unreadable or binary files.
    }
  }
  return checkEntries(entries, limit);
}

function parseRoot(args) {
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--root' && args[index + 1]) {
      return path.resolve(args[index + 1]);
    }
    if (args[index].startsWith('--root=')) {
      return path.resolve(args[index].slice('--root='.length));
    }
  }
  return process.cwd();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = parseRoot(process.argv.slice(2));
  const violations = checkRepository(root);
  for (const violation of violations) {
    console.error(`${violation.path}: ${violation.lines} lines (limit ${MAX_LINES})`);
  }
  if (violations.length > 0) {
    console.error(`Line limit failed: ${violations.length} file(s) exceed ${MAX_LINES} lines.`);
    process.exit(1);
  }
  console.log(`Line limit passed: all first-party files are <= ${MAX_LINES} lines.`);
}
