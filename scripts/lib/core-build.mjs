// Trusted Core build wrapper. Computes the production input digest and bound
// build configuration before Cargo runs, invokes Cargo with explicit settings,
// parses Cargo's JSON artifact stream to capture the actual produced binary,
// proves inputs did not change during the build, and publishes an immutable
// binary+manifest pair before any other Cargo job can overwrite the shared
// target artifact. Provenance-only post-hoc stamping is intentionally absent.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  BUILD_TOOL_ID,
  DEFAULT_PROVENANCE_SUFFIX,
  PROVENANCE_SCHEMA_VERSION,
  abiForTarget,
  assertValidCoreProvenance,
  computeBoundInputDigest,
  computeBuildConfigDigest,
  expectedCoreVersion,
  gitSnapshotInfo,
  normalizeFeatures,
  readCompileTimeEnv,
  rustcInfo,
  sha256File,
} from './core-provenance.mjs';
import { computeCoreInputDigest } from './core-build-inputs.mjs';

function sleepSync(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function acquireBuildLock(lockDir, timeoutMs) {
  const started = Date.now();
  while (true) {
    try {
      fs.mkdirSync(lockDir);
      try {
        fs.writeFileSync(
          path.join(lockDir, 'owner.json'),
          `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`
        );
      } catch {
        // The lock directory itself is authoritative; owner metadata is diagnostic.
      }
      return () => fs.rmSync(lockDir, { recursive: true, force: true });
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error;
      try {
        const stat = fs.statSync(lockDir);
        if (Date.now() - stat.mtimeMs > 2 * 60 * 60 * 1000) {
          fs.rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        // Lock disappeared or is unreadable; retry acquisition.
      }
      if (Date.now() - started > timeoutMs) {
        throw new Error(`Timed out waiting for Core build lock: ${lockDir}`);
      }
      sleepSync(200);
    }
  }
}

function cargoArtifacts(stdout) {
  const artifacts = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (
      message.reason === 'compiler-artifact' &&
      message.target?.name === 'ruangkit-core' &&
      Array.isArray(message.target.kind) &&
      message.target.kind.includes('bin') &&
      typeof message.executable === 'string'
    ) {
      artifacts.push(message);
    }
  }
  return artifacts;
}

function validateCargoProfile(artifact, requestedProfile) {
  const profile = artifact.profile;
  if (!profile || typeof profile !== 'object') {
    throw new Error('Cargo artifact did not report a profile');
  }
  if (profile.test === true) throw new Error('Cargo artifact unexpectedly reports a test profile');
  if (requestedProfile === 'debug' && profile.debug_assertions === false) {
    throw new Error('Cargo artifact profile does not match requested debug profile');
  }
  if (requestedProfile === 'release' && profile.debug_assertions === true) {
    throw new Error('Cargo artifact profile does not match requested release profile');
  }
}

function truncateDetail(value, limit = 4000) {
  const text = String(value || '').trim();
  return text.length > limit ? `${text.slice(0, limit)}...` : text;
}

export function buildCoreArtifact(root, options = {}) {
  const absoluteRoot = path.resolve(root);
  const env = options.env ?? process.env;
  const profile = options.profile ?? 'debug';
  if (!['debug', 'release'].includes(profile)) {
    throw new Error(`Unsupported Core build profile: ${profile}`);
  }
  const features = normalizeFeatures(options.features ?? []);
  const toolchain = options.toolchain ?? {
    rustc: rustcInfo(absoluteRoot, env).release,
    host: rustcInfo(absoluteRoot, env).host,
  };
  const host = options.hostTarget ?? toolchain.host;
  const target = options.target ?? host;
  if (!host) throw new Error('Unable to determine Core host target');
  if (target !== host) {
    throw new Error(`Core build target ${target} does not match host ${host}; local artifact verification requires the host target`);
  }
  const cargo = options.cargo || env.CARGO || 'cargo';
  const cargoTargetDir = options.cargoTargetDir
    ? path.resolve(absoluteRoot, options.cargoTargetDir)
    : env.CARGO_TARGET_DIR
      ? path.resolve(absoluteRoot, env.CARGO_TARGET_DIR)
      : path.join(absoluteRoot, 'ruangkit-core', 'target');
  fs.mkdirSync(cargoTargetDir, { recursive: true });
  const lockDir = path.join(cargoTargetDir, '.rk-build.lock');
  const releaseLock = acquireBuildLock(lockDir, options.lockTimeoutMs ?? 15 * 60 * 1000);
  let createdArtifactDir = null;
  try {
    const sourceBefore = computeCoreInputDigest(absoluteRoot);
    const compileEnvBefore = readCompileTimeEnv(absoluteRoot, env);
    const gitBefore = gitSnapshotInfo(absoluteRoot, env);
    const rustflags = typeof env.RUSTFLAGS === 'string' ? env.RUSTFLAGS : '';
    const encodedRustflags =
      typeof env.CARGO_ENCODED_RUSTFLAGS === 'string' ? env.CARGO_ENCODED_RUSTFLAGS : '';
    const config = {
      profile,
      features,
      target,
      rustflags,
      encodedRustflags,
      compileTimeEnv: compileEnvBefore,
      toolchain: { rustc: toolchain.rustc, host: toolchain.host },
    };
    const buildConfigDigest = computeBuildConfigDigest(config);
    const inputDigest = computeBoundInputDigest(sourceBefore.digest, buildConfigDigest);

    const args = [
      'build',
      '--locked',
      '--manifest-path',
      path.join(absoluteRoot, 'ruangkit-core', 'Cargo.toml'),
      '--bin',
      'ruangkit-core',
      '--profile',
      profile,
      '--target',
      target,
      '--message-format=json-render-diagnostics',
    ];
    if (features.length > 0) args.push('--features', features.join(','));
    const result = spawnSync(cargo, args, {
      cwd: absoluteRoot,
      env: {
        ...env,
        CARGO_TARGET_DIR: cargoTargetDir,
        CARGO_TERM_COLOR: env.CARGO_TERM_COLOR ?? 'never',
      },
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
    if (result.error) throw new Error(`Cargo build failed to start: ${result.error.message}`);
    if (result.status !== 0) {
      throw new Error(
        `Cargo build failed (${result.status}): ${truncateDetail(result.stderr || result.stdout)}`
      );
    }
    const artifacts = cargoArtifacts(result.stdout);
    if (artifacts.length !== 1) {
      throw new Error(`Expected exactly one ruangkit-core Cargo binary artifact, got ${artifacts.length}`);
    }
    const artifact = artifacts[0];
    validateCargoProfile(artifact, profile);
    if (Array.isArray(artifact.features)) {
      const actualFeatures = normalizeFeatures(artifact.features);
      if (JSON.stringify(actualFeatures) !== JSON.stringify(features)) {
        throw new Error(
          `Cargo artifact features [${actualFeatures.join(',')}] do not match requested [${features.join(',')}]`
        );
      }
    }
    const executable = path.resolve(absoluteRoot, artifact.executable);
    const relativeExecutable = path.relative(cargoTargetDir, executable);
    if (relativeExecutable.startsWith('..') || path.isAbsolute(relativeExecutable)) {
      throw new Error(`Cargo reported an executable outside the target directory: ${executable}`);
    }
    const executableStat = fs.lstatSync(executable, { throwIfNoEntry: false });
    if (!executableStat || executableStat.isSymbolicLink() || !executableStat.isFile()) {
      throw new Error(`Cargo artifact is not a regular file: ${executable}`);
    }

    const sourceAfter = computeCoreInputDigest(absoluteRoot);
    const compileEnvAfter = readCompileTimeEnv(absoluteRoot, env);
    const gitAfter = gitSnapshotInfo(absoluteRoot, env);
    if (sourceAfter.digest !== sourceBefore.digest || sourceAfter.fileCount !== sourceBefore.fileCount) {
      throw new Error(
        `Core build inputs changed during build: ${sourceBefore.digest} -> ${sourceAfter.digest}`
      );
    }
    if (JSON.stringify(compileEnvAfter) !== JSON.stringify(compileEnvBefore)) {
      throw new Error('Core compile-time public configuration changed during build');
    }
    if (gitAfter.commit !== gitBefore.commit) {
      throw new Error('Core Git revision changed during build');
    }

    const binarySha256 = sha256File(executable);
    const version = expectedCoreVersion(absoluteRoot);
    const snapshotId = gitBefore.commit
      ? `git:${gitBefore.commit}${gitBefore.dirty ? '+dirty' : ''}`
      : `snapshot:${sourceBefore.digest}`;
    const manifest = {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      buildTool: BUILD_TOOL_ID,
      version,
      binarySha256,
      sourceDigest: sourceBefore.digest,
      inputFileCount: sourceBefore.fileCount,
      inputDigest,
      buildConfigDigest,
      target,
      abi: abiForTarget(target),
      profile,
      features,
      rustflags,
      encodedRustflags,
      compileTimeEnv: compileEnvBefore,
      toolchain: { rustc: toolchain.rustc, host: toolchain.host },
      commit: gitBefore.commit,
      dirty: gitBefore.dirty,
      snapshotId,
    };

    let artifactDir;
    if (options.artifactDir) {
      artifactDir = path.resolve(options.artifactDir);
      fs.mkdirSync(path.dirname(artifactDir), { recursive: true });
      try {
        fs.mkdirSync(artifactDir);
      } catch (error) {
        if (error && error.code === 'EEXIST') {
          throw new Error(`Artifact directory already exists; refusing to overwrite: ${artifactDir}`);
        }
        throw error;
      }
    } else {
      const baseDir = path.join(cargoTargetDir, 'verified-artifacts');
      fs.mkdirSync(baseDir, { recursive: true });
      const unique = `${Date.now().toString(36)}-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
      artifactDir = path.join(
        baseDir,
        `${sourceBefore.digest.slice(0, 16)}-${profile}-${target}-${binarySha256.slice(0, 12)}-${unique}`
      );
      fs.mkdirSync(artifactDir);
    }
    createdArtifactDir = artifactDir;
    const binaryPath = path.join(artifactDir, path.basename(executable));
    const provenancePath = `${binaryPath}${DEFAULT_PROVENANCE_SUFFIX}`;
    fs.copyFileSync(executable, binaryPath);
    fs.chmodSync(binaryPath, executableStat.mode & 0o777);
    if (sha256File(binaryPath) !== binarySha256) {
      throw new Error('Published binary copy checksum does not match the Cargo artifact');
    }
    fs.writeFileSync(provenancePath, `${JSON.stringify(manifest, null, 2)}\n`);
    assertValidCoreProvenance(absoluteRoot, binaryPath, {
      provenancePath,
      env,
      hostTarget: host,
      expectedProfile: profile,
      expectedFeatures: features,
    });
    createdArtifactDir = null;
    return { artifactDir, binaryPath, provenancePath, manifest };
  } catch (error) {
    if (createdArtifactDir) fs.rmSync(createdArtifactDir, { recursive: true, force: true });
    throw error;
  } finally {
    releaseLock();
  }
}
