// Deterministic production build-input policy for the Rust Core.
//
// Both provenance digests and remote snapshot sync consume this policy so a
// local checkout and a synced remote checkout hash the same set of files.
// Vendor test/example/bench directories (including public test certificate
// fixtures) are not production build inputs. Required manifests/sources must
// exist and be regular files; symlinks are rejected rather than followed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const CORE_INPUT_POLICY_VERSION = 1;
export const PUBLIC_COMPILE_TIME_ENV = Object.freeze(['CORE_SIGNING_PUBLIC_KEY']);

const REQUIRED_ROOT_FILES = ['ruangkit-core/Cargo.toml', 'ruangkit-core/Cargo.lock'];
const OPTIONAL_ROOT_FILES = [
  'ruangkit-core/build.rs',
  'ruangkit-core/rust-toolchain',
  'ruangkit-core/rust-toolchain.toml',
  'ruangkit-core/.cargo/config.toml',
  'ruangkit-core/.cargo/config',
];
const VENDOR_SKIPPED_DIRS = new Set([
  'tests',
  'certs',
  'examples',
  'benches',
  'target',
  '.git',
  'node_modules',
]);
const INCLUDE_PATTERN = /\b(include|include_str|include_bytes)!\s*\(\s*"([^"]+)"\s*\)/g;
const ENV_PATTERN = /\b(env|option_env)!\s*\(\s*"([^"]+)"\s*\)/g;

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function normalizeRelative(root, absolute) {
  return path.relative(root, absolute).split(path.sep).join('/');
}

function isSafeRelative(relative) {
  if (!relative || relative.startsWith('/') || relative.includes('\0') || relative.includes('\\')) {
    return false;
  }
  return !relative.split('/').some((segment) => segment === '' || segment === '.' || segment === '..');
}

function lstatRegular(root, relative, { required }) {
  if (!isSafeRelative(relative)) throw new Error(`Unsafe Core build input path: ${relative}`);
  const segments = relative.split('/');
  let current = root;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        if (required) throw new Error(`Required Core build input is missing: ${relative}`);
        return null;
      }
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`Core build input must not be a symbolic link: ${relative}`);
    }
    const last = index === segments.length - 1;
    if (last) {
      if (!stat.isFile()) {
        throw new Error(`Core build input must be a regular file: ${relative}`);
      }
      return stat;
    }
    if (!stat.isDirectory()) {
      throw new Error(`Core build input parent is not a directory: ${relative}`);
    }
  }
  return null;
}

function lstatRequiredDirectory(root, relative) {
  if (!isSafeRelative(relative)) throw new Error(`Unsafe Core build input path: ${relative}`);
  const segments = relative.split('/');
  let current = root;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        throw new Error(`Required Core build directory is missing: ${relative}`);
      }
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`Core build input directory must not be a symbolic link: ${relative}`);
    }
    if (!stat.isDirectory()) {
      throw new Error(`Core build input path is not a directory: ${relative}`);
    }
  }
}

function walkRegularFiles(root, relativeDirectory, files, { skipDirNames = new Set() } = {}) {
  const directory = path.join(root, relativeDirectory);
  const entries = fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const relative = `${relativeDirectory}/${entry.name}`;
    const absolute = path.join(root, relative);
    const stat = fs.lstatSync(absolute);
    if (stat.isSymbolicLink()) {
      throw new Error(`Core build input must not be a symbolic link: ${relative}`);
    }
    if (stat.isDirectory()) {
      if (skipDirNames.has(entry.name)) continue;
      walkRegularFiles(root, relative, files, { skipDirNames });
    } else if (stat.isFile()) {
      files.add(relative);
    } else {
      throw new Error(`Core build input must be a regular file or directory: ${relative}`);
    }
  }
}

function parseWorkspaceMembers(manifestText) {
  const match = manifestText.match(/^\s*members\s*=\s*\[([\s\S]*?)\]/m);
  if (!match) return [];
  return [...match[1].matchAll(/"([^"]+)"/g)].map((item) => item[1]);
}

function parsePatchPaths(manifestText) {
  const paths = [];
  let inPatch = false;
  for (const line of manifestText.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) {
      inPatch = /^\s*\[patch\./.test(line);
      continue;
    }
    if (!inPatch) continue;
    const match = line.match(/^\s*[A-Za-z0-9_-]+\s*=\s*\{[^}]*\bpath\s*=\s*["']([^"']+)["']/);
    if (match) paths.push(match[1]);
  }
  return paths;
}

function isSkippedVendorInput(relative) {
  const segments = relative.split('/');
  const vendorIndex = segments.indexOf('vendor');
  if (vendorIndex < 0) return false;
  // ruangkit-core/vendor/<crate>/<path...>; test/example/cert directories are
  // not production build inputs even when referenced from cfg(test) modules.
  return segments.slice(vendorIndex + 2).some((segment) => VENDOR_SKIPPED_DIRS.has(segment));
}

function scanRustReferences(root, initialFiles) {
  const files = new Set(initialFiles);
  const queue = [...initialFiles].filter((relative) => relative.endsWith('.rs'));
  const checkedRustFiles = new Set();
  while (queue.length > 0) {
    const relative = queue.shift();
    if (checkedRustFiles.has(relative)) continue;
    checkedRustFiles.add(relative);
    const absolute = path.join(root, relative);
    const text = fs.readFileSync(absolute, 'utf8');
    for (const match of text.matchAll(ENV_PATTERN)) {
      const name = match[2];
      if (name.startsWith('CARGO_')) continue;
      if (!PUBLIC_COMPILE_TIME_ENV.includes(name)) {
        throw new Error(
          `Unknown compile-time environment input ${name} referenced in ${relative}; add an explicit public policy entry before building.`
        );
      }
    }
    for (const match of text.matchAll(INCLUDE_PATTERN)) {
      const target = path.resolve(path.dirname(absolute), match[2]);
      const targetRelative = normalizeRelative(root, target);
      if (!isSafeRelative(targetRelative) || !targetRelative.startsWith('ruangkit-core/')) {
        throw new Error(`Core include! reference escapes ruangkit-core: ${match[2]} in ${relative}`);
      }
      if (isSkippedVendorInput(targetRelative)) continue;
      if (!files.has(targetRelative)) {
        lstatRegular(root, targetRelative, { required: true });
        files.add(targetRelative);
        if (targetRelative.endsWith('.rs')) queue.push(targetRelative);
      }
    }
  }
  return files;
}

export function listCoreBuildInputs(root) {
  const absoluteRoot = path.resolve(root);
  lstatRequiredDirectory(absoluteRoot, 'ruangkit-core');
  const files = new Set();

  for (const relative of REQUIRED_ROOT_FILES) {
    lstatRegular(absoluteRoot, relative, { required: true });
    files.add(relative);
  }
  for (const relative of OPTIONAL_ROOT_FILES) {
    if (lstatRegular(absoluteRoot, relative, { required: false })) files.add(relative);
  }

  lstatRequiredDirectory(absoluteRoot, 'ruangkit-core/src');
  walkRegularFiles(absoluteRoot, 'ruangkit-core/src', files);
  if (![...files].some((relative) => relative.startsWith('ruangkit-core/src/') && relative.endsWith('.rs'))) {
    throw new Error('Required Core source files are missing under ruangkit-core/src');
  }

  const manifestText = fs.readFileSync(path.join(absoluteRoot, 'ruangkit-core', 'Cargo.toml'), 'utf8');
  for (const member of parseWorkspaceMembers(manifestText)) {
    const memberRoot = `ruangkit-core/${member.replace(/\/+$/, '')}`;
    if (!isSafeRelative(member) || member.startsWith('/') || member.split('/').includes('..')) {
      throw new Error(`Unsafe workspace member path: ${member}`);
    }
    lstatRequiredDirectory(absoluteRoot, memberRoot);
    const crateManifest = `${memberRoot}/Cargo.toml`;
    lstatRegular(absoluteRoot, crateManifest, { required: true });
    files.add(crateManifest);
    const buildScript = `${memberRoot}/build.rs`;
    if (lstatRegular(absoluteRoot, buildScript, { required: false })) files.add(buildScript);
    const sourceRoot = `${memberRoot}/src`;
    lstatRequiredDirectory(absoluteRoot, sourceRoot);
    const before = files.size;
    walkRegularFiles(absoluteRoot, sourceRoot, files);
    if (files.size === before) {
      throw new Error(`Required source files are missing for workspace member: ${member}`);
    }
  }

  for (const patchPath of parsePatchPaths(manifestText)) {
    const vendorRoot = `ruangkit-core/${patchPath.replace(/\/+$/, '')}`;
    if (!isSafeRelative(patchPath) || patchPath.split('/').includes('..')) {
      throw new Error(`Unsafe vendored patch path: ${patchPath}`);
    }
    lstatRequiredDirectory(absoluteRoot, vendorRoot);
    const vendorManifest = `${vendorRoot}/Cargo.toml`;
    lstatRegular(absoluteRoot, vendorManifest, { required: true });
    files.add(vendorManifest);
    const buildScript = `${vendorRoot}/build.rs`;
    if (lstatRegular(absoluteRoot, buildScript, { required: false })) files.add(buildScript);
    const sourceRoot = `${vendorRoot}/src`;
    lstatRequiredDirectory(absoluteRoot, sourceRoot);
    const before = files.size;
    walkRegularFiles(absoluteRoot, sourceRoot, files);
    if (files.size === before) {
      throw new Error(`Required source files are missing for vendored crate: ${patchPath}`);
    }
    walkRegularFiles(absoluteRoot, vendorRoot, files, { skipDirNames: VENDOR_SKIPPED_DIRS });
  }

  const scanned = scanRustReferences(absoluteRoot, files);
  return [...scanned].sort();
}

export function computeCoreInputDigest(root) {
  const relativeFiles = listCoreBuildInputs(root);
  const rows = relativeFiles.map((relative) => {
    const hash = sha256File(path.join(root, relative));
    return `${relative}\0${hash}`;
  });
  return {
    digest: sha256Buffer(Buffer.from(rows.join('\n'), 'utf8')),
    fileCount: relativeFiles.length,
  };
}

export function readCompileTimeEnv(root, env = process.env) {
  listCoreBuildInputs(root);
  const values = {};
  for (const name of [...PUBLIC_COMPILE_TIME_ENV].sort()) {
    values[name] = typeof env[name] === 'string' ? env[name] : null;
  }
  return values;
}

export function corePolicySummary() {
  return {
    policyVersion: CORE_INPUT_POLICY_VERSION,
    publicCompileTimeEnv: [...PUBLIC_COMPILE_TIME_ENV],
    vendorSkippedDirs: [...VENDOR_SKIPPED_DIRS].sort(),
  };
}
