#!/usr/bin/env node
// Content-based provenance for the Rust Core binary. No timestamps are trusted
// for freshness/acceptance: source/input digest + binary SHA-256 + target and
// explicitly requested build configuration are verified before a supplied
// binary is used. Manifests are only produced by the trusted build wrapper.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  PUBLIC_COMPILE_TIME_ENV,
  computeCoreInputDigest,
  listCoreBuildInputs,
  readCompileTimeEnv,
  sha256File,
} from './core-build-inputs.mjs';

export { computeCoreInputDigest, listCoreBuildInputs, readCompileTimeEnv, sha256File };

export const PROVENANCE_SCHEMA_VERSION = 2;
export const BUILD_TOOL_ID = 'core-provenance-build-v1';
export const DEFAULT_PROVENANCE_SUFFIX = '.provenance.json';

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function normalizeFeatures(features = []) {
  if (!Array.isArray(features)) throw new Error('Core features must be an array');
  const normalized = features.map((item) => {
    if (typeof item !== 'string' || !/^[A-Za-z0-9_-]+$/.test(item)) {
      throw new Error(`Invalid Core feature name: ${String(item)}`);
    }
    return item;
  });
  return [...new Set(normalized)].sort();
}

function canonicalCompileTimeEnv(values) {
  const result = {};
  for (const name of [...PUBLIC_COMPILE_TIME_ENV].sort()) {
    const value = values?.[name];
    result[name] = typeof value === 'string' ? value : null;
  }
  return result;
}

export function computeBuildConfigDigest(config) {
  const canonical = {
    profile: config.profile,
    features: normalizeFeatures(config.features || []),
    target: config.target,
    rustflags: config.rustflags || '',
    encodedRustflags: config.encodedRustflags || '',
    compileTimeEnv: canonicalCompileTimeEnv(config.compileTimeEnv),
    toolchain: {
      rustc: config.toolchain?.rustc ?? null,
      host: config.toolchain?.host ?? null,
    },
  };
  return sha256Buffer(Buffer.from(JSON.stringify(canonical), 'utf8'));
}

export function computeBoundInputDigest(sourceDigest, buildConfigDigest) {
  return sha256Buffer(Buffer.from(`${sourceDigest}\n${buildConfigDigest}`, 'utf8'));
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

export function rustcInfo(root = process.cwd(), env = process.env) {
  const result = spawnSync(env.RUSTC || 'rustc', ['-vV'], {
    cwd: root,
    encoding: 'utf8',
    env,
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

export function hostTarget(root = process.cwd(), explicitHostTarget, env = process.env) {
  if (explicitHostTarget) return explicitHostTarget;
  return rustcInfo(root, env).host || platformTargetTriple();
}

export function abiForTarget(target) {
  const segments = String(target).split('-');
  return segments.length >= 4 ? segments[segments.length - 1] : 'unknown';
}

export function gitSnapshotInfo(root, env = process.env) {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', env });
  if (head.status !== 0 || !head.stdout.trim()) {
    return { commit: null, dirty: null };
  }
  const status = spawnSync('git', ['status', '--porcelain', '--', 'ruangkit-core'], {
    cwd: root,
    encoding: 'utf8',
    env,
  });
  return {
    commit: head.stdout.trim(),
    dirty: status.status === 0 ? status.stdout.trim().length > 0 : null,
  };
}

export function defaultProvenancePath(binaryPath) {
  return `${path.resolve(binaryPath)}${DEFAULT_PROVENANCE_SUFFIX}`;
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
  if (manifest?.buildTool !== BUILD_TOOL_ID) {
    errors.push('Core provenance manifest was not produced by the trusted build wrapper');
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

  let current = null;
  try {
    current = computeCoreInputDigest(root);
  } catch (error) {
    errors.push(`Core source/input policy failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (current) {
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
  }

  const env = options.env ?? process.env;
  let expectedCompileTimeEnv = null;
  try {
    expectedCompileTimeEnv = readCompileTimeEnv(root, env);
  } catch (error) {
    errors.push(`Core compile-time environment policy failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  const expectedProfile = options.expectedProfile ?? 'debug';
  const expectedFeatures = normalizeFeatures(options.expectedFeatures ?? []);
  const expectedTarget = options.expectedTarget ?? options.hostTarget ?? hostTarget(root, undefined, env);
  const expectedRustflags = options.expectedRustflags ?? (typeof env.RUSTFLAGS === 'string' ? env.RUSTFLAGS : '');
  const expectedEncodedRustflags =
    options.expectedEncodedRustflags ??
    (typeof env.CARGO_ENCODED_RUSTFLAGS === 'string' ? env.CARGO_ENCODED_RUSTFLAGS : '');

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
  } else if (manifest.profile !== expectedProfile) {
    errors.push(
      `Core provenance profile mismatch: manifest ${manifest.profile}, expected ${expectedProfile}`
    );
  }

  let manifestFeatures = null;
  if (!Array.isArray(manifest.features) || manifest.features.some((item) => typeof item !== 'string')) {
    errors.push('Core provenance features must be a string array');
  } else {
    try {
      manifestFeatures = normalizeFeatures(manifest.features);
      if (JSON.stringify(manifestFeatures) !== JSON.stringify(expectedFeatures)) {
        errors.push(
          `Core provenance features mismatch: manifest [${manifestFeatures.join(',')}], expected [${expectedFeatures.join(',')}]`
        );
      }
    } catch (error) {
      errors.push(`Core provenance features are invalid: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (!manifest.toolchain || typeof manifest.toolchain !== 'object' || !manifest.toolchain.rustc) {
    errors.push('Core provenance toolchain record is missing');
  } else if (manifest.toolchain.host !== manifest.target) {
    errors.push(
      `Core provenance toolchain host ${manifest.toolchain.host} does not match target ${manifest.target}`
    );
  }

  if (typeof manifest.rustflags !== 'string') {
    errors.push('Core provenance rustflags record is missing');
  } else if (manifest.rustflags !== expectedRustflags) {
    errors.push('Core provenance RUSTFLAGS mismatch with expected build configuration');
  }
  if (typeof manifest.encodedRustflags !== 'string') {
    errors.push('Core provenance encoded rustflags record is missing');
  } else if (manifest.encodedRustflags !== expectedEncodedRustflags) {
    errors.push('Core provenance CARGO_ENCODED_RUSTFLAGS mismatch with expected build configuration');
  }

  if (!manifest.compileTimeEnv || typeof manifest.compileTimeEnv !== 'object' || Array.isArray(manifest.compileTimeEnv)) {
    errors.push('Core provenance compile-time environment record is missing');
  } else if (expectedCompileTimeEnv) {
    const expectedKeys = Object.keys(expectedCompileTimeEnv).sort();
    const actualKeys = Object.keys(manifest.compileTimeEnv).sort();
    if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
      errors.push('Core provenance compile-time environment keys do not match policy');
    } else {
      for (const name of expectedKeys) {
        if (manifest.compileTimeEnv[name] !== expectedCompileTimeEnv[name]) {
          errors.push(`Core provenance compile-time environment mismatch for ${name}`);
        }
      }
    }
  }

  if (typeof manifest.buildConfigDigest !== 'string' || typeof manifest.inputDigest !== 'string') {
    errors.push('Core provenance build configuration digest is missing');
  } else if (manifestFeatures) {
    try {
      const computedConfigDigest = computeBuildConfigDigest({
        profile: manifest.profile,
        features: manifestFeatures,
        target: manifest.target,
        rustflags: manifest.rustflags,
        encodedRustflags: manifest.encodedRustflags,
        compileTimeEnv: manifest.compileTimeEnv,
        toolchain: manifest.toolchain,
      });
      if (manifest.buildConfigDigest !== computedConfigDigest) {
        errors.push('Core provenance build configuration digest mismatch');
      }
      if (manifest.inputDigest !== computeBoundInputDigest(manifest.sourceDigest, computedConfigDigest)) {
        errors.push('Core provenance input digest mismatch');
      }
    } catch (error) {
      errors.push(`Core provenance build configuration is invalid: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (typeof manifest.commit === 'string' && manifest.commit) {
    const expectedSnapshot = `git:${manifest.commit}${manifest.dirty ? '+dirty' : ''}`;
    if (manifest.snapshotId !== expectedSnapshot) {
      errors.push('Core provenance snapshot identifier does not match git snapshot');
    }
  } else if (manifest.snapshotId !== `snapshot:${manifest.sourceDigest}`) {
    errors.push('Core provenance snapshot identifier does not match source digest');
  }

  if (errors.length === 0) {
    const runVersion =
      options.runVersion ||
      ((binary) => {
        const result = spawnSync(binary, ['version'], { encoding: 'utf8', env });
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
