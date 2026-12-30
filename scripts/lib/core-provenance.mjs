#!/usr/bin/env node
// Content-based provenance for the Rust Core binary. No timestamps are trusted
// for freshness/acceptance: source/input digest + binary SHA-256 + target and
// build configuration are verified before a supplied binary is used.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PROVENANCE_SCHEMA_VERSION = 1;
export const DEFAULT_PROVENANCE_SUFFIX = '.provenance.json';

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function normalizeRelative(root, absolute) {
  return path.relative(root, absolute).split(path.sep).join('/');
}

function walkFiles(directory, include, output) {
  if (!fs.existsSync(directory)) return;
  const stat = fs.statSync(directory);
  if (!stat.isDirectory()) {
    if (include(directory)) output.add(directory);
    return;
  }
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (['target', 'node_modules', 'dist', '.git', '.tsbuild', 'coverage', 'data'].includes(entry.name)) continue;
      walkFiles(path.join(directory, entry.name), include, output);
    } else if (entry.isFile()) {
      const full = path.join(directory, entry.name);
      if (include(full)) output.add(full);
    }
  }
}

export function listCoreBuildInputs(root) {
  const coreRoot = path.join(root, 'ruangkit-core');
  const files = new Set();
  const includeDirect = (relative) => {
    const absolute = path.join(coreRoot, relative);
    if (fs.existsSync(absolute) && fs.statSync(absolute).isFile()) files.add(absolute);
  };
  for (const relative of [
    'Cargo.toml',
    'Cargo.lock',
    'build.rs',
    'rust-toolchain',
    'rust-toolchain.toml',
    '.cargo/config.toml',
    '.cargo/config',
  ]) {
    includeDirect(relative);
  }
  walkFiles(path.join(coreRoot, 'src'), (file) => file.endsWith('.rs'), files);
  walkFiles(
    path.join(coreRoot, 'crates'),
    (file) => {
      const base = path.basename(file);
      if (base === 'Cargo.toml' || base === 'build.rs') return true;
      if (!file.endsWith('.rs')) return false;
      const relative = normalizeRelative(coreRoot, file);
      const segments = relative.split('/');
      // crates/<crate>/src/...; crate test/ dirs are not binary build inputs.
      return segments[0] === 'crates' && segments.length > 3 && segments[2] === 'src';
    },
    files
  );
  walkFiles(path.join(coreRoot, 'vendor'), () => true, files);
  return [...files].map((absolute) => normalizeRelative(root, absolute)).sort();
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

export function expectedCoreVersion(root) {
  const manifest = fs.readFileSync(path.join(root, 'ruangkit-core', 'Cargo.toml'), 'utf8');
  const section = manifest.split(/^\[package\]\s*$/m)[1] ?? '';
  const match = section.match(/^version\s*=\s*"([^"]+)"/m);
  if (!match) throw new Error('Could not read ruangkit-core package version from Cargo.toml');
  return match[1];
}

export function platformTargetTriple(platform = process.platform, arch = process.arch) {
  const archPart = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : arch;
  if (platform === 'linux') return `${archPart}-unknown-linux-gnu`;
  if (platform === 'darwin') return `${archPart}-apple-darwin`;
  if (platform === 'win32') return `${archPart}-pc-windows-msvc`;
  return `${archPart}-unknown-${platform}`;
}

export function rustcInfo(root = process.cwd()) {
  const result = spawnSync(process.env.RUSTC || 'rustc', ['-vV'], {
    cwd: root,
    encoding: 'utf8',
  });
  if (result.status !== 0 || !result.stdout) {
    return {
      release: 'unknown',
      host: platformTargetTriple(),
      source: 'platform-fallback',
    };
  }
  let release = 'unknown';
  let host = platformTargetTriple();
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('release:')) release = line.slice('release:'.length).trim();
    if (line.startsWith('host:')) host = line.slice('host:'.length).trim();
  }
  return { release, host, source: 'rustc-vV' };
}

export function hostTarget(root = process.cwd(), explicitHostTarget) {
  if (explicitHostTarget) return explicitHostTarget;
  return rustcInfo(root).host || platformTargetTriple();
}

function abiForTarget(target) {
  const segments = String(target).split('-');
  return segments.length >= 4 ? segments[segments.length - 1] : 'unknown';
}

function gitSnapshotInfo(root) {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  if (head.status !== 0 || !head.stdout.trim()) {
    return { commit: null, dirty: null };
  }
  const status = spawnSync('git', ['status', '--porcelain', '--', 'ruangkit-core'], {
    cwd: root,
    encoding: 'utf8',
  });
  return {
    commit: head.stdout.trim(),
    dirty: status.status === 0 ? status.stdout.trim().length > 0 : null,
  };
}

export function createCoreProvenance(root, binaryPath, options = {}) {
  const absoluteBinary = path.resolve(binaryPath);
  if (!fs.existsSync(absoluteBinary) || !fs.statSync(absoluteBinary).isFile()) {
    throw new Error(`Core binary does not exist or is not a file: ${absoluteBinary}`);
  }
  const { digest, fileCount } = computeCoreInputDigest(root);
  const version = expectedCoreVersion(root);
  const toolchain = options.toolchain || {
    rustc: rustcInfo(root).release,
    host: hostTarget(root, options.hostTarget),
  };
  const target = options.target || toolchain.host || hostTarget(root);
  const profile = options.profile || 'debug';
  const features = [...new Set(options.features || [])].sort();
  const snapshot = gitSnapshotInfo(root);
  const snapshotId = snapshot.commit
    ? `git:${snapshot.commit}${snapshot.dirty ? '+dirty' : ''}`
    : `snapshot:${digest}`;
  return {
    schemaVersion: PROVENANCE_SCHEMA_VERSION,
    version,
    binarySha256: sha256File(absoluteBinary),
    sourceDigest: digest,
    inputFileCount: fileCount,
    target,
    abi: abiForTarget(target),
    profile,
    features,
    toolchain,
    commit: snapshot.commit,
    dirty: snapshot.dirty,
    snapshotId,
  };
}

export function defaultProvenancePath(binaryPath) {
  return `${path.resolve(binaryPath)}${DEFAULT_PROVENANCE_SUFFIX}`;
}

export function writeCoreProvenance(root, binaryPath, options = {}) {
  const manifest = createCoreProvenance(root, binaryPath, options);
  const output = options.output
    ? path.resolve(options.output)
    : defaultProvenancePath(binaryPath);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`);
  return { manifest, output };
}

export function verifyCoreProvenance(root, binaryPath, options = {}) {
  const errors = [];
  const absoluteBinary = path.resolve(binaryPath);
  const provenancePath = options.provenancePath
    ? path.resolve(options.provenancePath)
    : defaultProvenancePath(absoluteBinary);
  if (!fs.existsSync(provenancePath)) {
    return {
      manifest: null,
      provenancePath,
      errors: [`Core provenance manifest is missing: ${provenancePath}`],
    };
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(provenancePath, 'utf8'));
  } catch (error) {
    return {
      manifest: null,
      provenancePath,
      errors: [`Core provenance manifest is not valid JSON: ${error.message}`],
    };
  }
  if (!manifest || typeof manifest !== 'object' || manifest.schemaVersion !== PROVENANCE_SCHEMA_VERSION) {
    errors.push(`Core provenance manifest has unsupported schemaVersion: ${manifest?.schemaVersion}`);
  }
  if (!fs.existsSync(absoluteBinary) || !fs.statSync(absoluteBinary).isFile()) {
    errors.push(`RUANGKIT_CORE_BIN does not exist or is not a file: ${absoluteBinary}`);
    return { manifest, provenancePath, errors };
  }
  const expectedVersion = options.version || expectedCoreVersion(root);
  if (manifest.version !== expectedVersion) {
    errors.push(
      `Core provenance version mismatch: manifest has ${manifest.version}, expected ${expectedVersion}`
    );
  }
  const binarySha = sha256File(absoluteBinary);
  if (manifest.binarySha256 !== binarySha) {
    errors.push(
      `Core binary SHA-256 mismatch: manifest ${manifest.binarySha256}, actual ${binarySha}`
    );
  }
  const current = computeCoreInputDigest(root);
  if (manifest.sourceDigest !== current.digest) {
    errors.push(
      `Core provenance is stale: source/input digest ${current.digest} does not match manifest ${manifest.sourceDigest}`
    );
  }
  if (manifest.inputFileCount !== current.fileCount) {
    errors.push(
      `Core provenance input count mismatch: manifest ${manifest.inputFileCount}, current ${current.fileCount}`
    );
  }
  const expectedTarget = hostTarget(root, options.hostTarget);
  if (manifest.target !== expectedTarget) {
    errors.push(
      `Core binary target is incompatible: manifest ${manifest.target}, host ${expectedTarget}`
    );
  }
  if (manifest.abi !== abiForTarget(expectedTarget)) {
    errors.push(
      `Core binary ABI is incompatible: manifest ${manifest.abi}, host ${abiForTarget(expectedTarget)}`
    );
  }
  if (!['debug', 'release'].includes(manifest.profile)) {
    errors.push(`Core provenance has invalid profile: ${manifest.profile}`);
  }
  if (!Array.isArray(manifest.features) || manifest.features.some((item) => typeof item !== 'string')) {
    errors.push('Core provenance features must be a string array');
  }
  if (options.expectedProfile && manifest.profile !== options.expectedProfile) {
    errors.push(
      `Core provenance profile mismatch: manifest ${manifest.profile}, expected ${options.expectedProfile}`
    );
  }
  if (options.expectedFeatures) {
    const expected = [...new Set(options.expectedFeatures)].sort();
    const actual = Array.isArray(manifest.features) ? [...manifest.features].sort() : [];
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      errors.push(
        `Core provenance features mismatch: manifest [${actual.join(',')}], expected [${expected.join(',')}]`
      );
    }
  }
  if (!manifest.toolchain || typeof manifest.toolchain !== 'object' || !manifest.toolchain.rustc) {
    errors.push('Core provenance toolchain record is missing');
  }
  if (typeof manifest.snapshotId !== 'string' || !manifest.snapshotId) {
    errors.push('Core provenance snapshot identifier is missing');
  } else if (manifest.snapshotId.startsWith('snapshot:') && manifest.snapshotId !== `snapshot:${manifest.sourceDigest}`) {
    errors.push('Core provenance snapshot identifier does not match source digest');
  }
  if (errors.length === 0) {
    const runVersion =
      options.runVersion ||
      ((binary) => {
        const result = spawnSync(binary, ['version'], { encoding: 'utf8' });
        if (result.status !== 0) {
          throw new Error((result.stderr || result.stdout || 'version command failed').trim());
        }
        return result.stdout.trim();
      });
    try {
      const output = String(runVersion(absoluteBinary)).trim();
      if (output !== `ruangkit-core v${expectedVersion}`) {
        errors.push(
          `Core binary version is incompatible: expected "ruangkit-core v${expectedVersion}", got "${output}"`
        );
      }
    } catch (error) {
      errors.push(
        `Core binary failed version check: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
  return { manifest, provenancePath, errors };
}

export function assertValidCoreProvenance(root, binaryPath, options = {}) {
  const result = verifyCoreProvenance(root, binaryPath, options);
  if (result.errors.length > 0) {
    throw new Error(`Core provenance verification failed:\n- ${result.errors.join('\n- ')}`);
  }
  return result;
}
