import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildCoreArtifact } from '../lib/core-build.mjs';
import { computeCoreInputDigest, listCoreBuildInputs } from '../lib/core-build-inputs.mjs';
import {
  BUILD_TOOL_ID,
  PROVENANCE_SCHEMA_VERSION,
  defaultProvenancePath,
  verifyCoreProvenance,
} from '../lib/core-provenance.mjs';

const scriptPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'core-provenance.mjs'
);
const TARGET = 'x86_64-unknown-linux-gnu';
let artifactCounter = 0;

function baseEnv(extra = {}) {
  return { PATH: process.env.PATH || '', HOME: process.env.HOME || os.homedir(), ...extra };
}

function makeFixtureRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-provenance-'));
  const write = (relative, content, mode) => {
    const absolute = path.join(root, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
    if (mode) fs.chmodSync(absolute, mode);
  };
  write(
    'ruangkit-core/Cargo.toml',
    [
      '[workspace]',
      'resolver = "2"',
      'members = ["crates/rk-domain"]',
      '',
      '[package]',
      'name = "ruangkit-core"',
      'version = "1.3.0"',
      'edition = "2021"',
      '',
      '[patch.crates-io]',
      'rumqttc = { path = "vendor/rumqttc" }',
      '',
    ].join('\n')
  );
  write('ruangkit-core/Cargo.lock', 'version = 4\n');
  write(
    'ruangkit-core/src/lib.rs',
    'pub const SIGNING: Option<&str> = option_env!("CORE_SIGNING_PUBLIC_KEY");\npub const DATA: &str = include_str!("../assets/data.txt");\npub fn value() -> u32 { 1 }\n'
  );
  write('ruangkit-core/assets/data.txt', 'fixture-data\n');
  write('ruangkit-core/crates/rk-domain/Cargo.toml', '[package]\nname = "rk-domain"\nversion = "0.1.0"\n');
  write('ruangkit-core/crates/rk-domain/src/lib.rs', 'pub const X: u32 = 1;\n');
  write('ruangkit-core/vendor/rumqttc/Cargo.toml', '[package]\nname = "rumqttc"\nversion = "0.25.1"\n');
  write('ruangkit-core/vendor/rumqttc/src/lib.rs', 'pub fn vendor() {}\n');
  write('ruangkit-core/vendor/rumqttc/tests/certs/broker.example.crt', 'harmless test certificate fixture\n');
  write('ruangkit-core/vendor/rumqttc/tests/certs/broker.example.key', 'harmless test key fixture marker\n');
  const fakeCargo = path.join(root, 'fake-cargo.cjs');
  fs.writeFileSync(
    fakeCargo,
    `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const env = process.env;
if (env.RK_FAKE_MUTATE) fs.appendFileSync(path.resolve(env.RK_FAKE_MUTATE), '// mutated during build\\n');
if (env.RK_FAKE_FAIL === '1') { console.error('fake cargo failed'); process.exit(7); }
let target = '';
let profile = 'debug';
let features = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--target') target = args[++i];
  else if (args[i] === '--profile') profile = args[++i];
  else if (args[i] === '--features') features = args[++i].split(',').filter(Boolean);
}
const outDir = path.join(env.CARGO_TARGET_DIR, target, profile);
fs.mkdirSync(outDir, { recursive: true });
const bin = path.join(outDir, 'ruangkit-core');
const version = env.RK_FAKE_VERSION || '1.3.0';
fs.writeFileSync(bin, '#!/bin/sh\\nif [ "$1" = "version" ]; then echo "ruangkit-core v' + version + '"; else exit 0; fi\\n');
fs.chmodSync(bin, 0o755);
console.log(JSON.stringify({
  reason: 'compiler-artifact',
  package_id: 'path+file:///fixture#ruangkit-core@1.3.0',
  target: { name: 'ruangkit-core', kind: ['bin'] },
  profile: { opt_level: profile === 'release' ? '3' : '0', debug_assertions: profile !== 'release', test: false },
  features: features.sort(),
  executable: bin,
  filenames: [bin],
}));
`,
    { mode: 0o755 }
  );
  return { root, fakeCargo };
}

function build(root, fakeCargo, options = {}) {
  artifactCounter += 1;
  const artifactDir = path.join(root, 'artifacts', `build-${artifactCounter}`);
  return buildCoreArtifact(root, {
    cargo: fakeCargo,
    env: baseEnv(),
    hostTarget: TARGET,
    toolchain: { rustc: '1.99.0', host: TARGET },
    artifactDir,
    ...options,
  });
}

function verify(root, binaryPath, extra = {}) {
  return verifyCoreProvenance(root, binaryPath, {
    env: baseEnv(),
    hostTarget: TARGET,
    ...extra,
  });
}

test('production input policy includes manifests/config/referenced files and excludes vendor test cert fixtures', () => {
  const { root } = makeFixtureRepo();
  try {
    const inputs = listCoreBuildInputs(root);
    for (const expected of [
      'ruangkit-core/Cargo.toml',
      'ruangkit-core/Cargo.lock',
      'ruangkit-core/src/lib.rs',
      'ruangkit-core/assets/data.txt',
      'ruangkit-core/crates/rk-domain/Cargo.toml',
      'ruangkit-core/crates/rk-domain/src/lib.rs',
      'ruangkit-core/vendor/rumqttc/Cargo.toml',
      'ruangkit-core/vendor/rumqttc/src/lib.rs',
    ]) {
      assert.ok(inputs.includes(expected), expected);
    }
    assert.ok(!inputs.some((item) => item.includes('vendor/rumqttc/tests/certs')));
    const before = computeCoreInputDigest(root);
    fs.appendFileSync(
      path.join(root, 'ruangkit-core/vendor/rumqttc/tests/certs/broker.example.crt'),
      'changed harmlessly\n'
    );
    fs.writeFileSync(
      path.join(root, 'ruangkit-core/vendor/rumqttc/tests/certs/another.example.key'),
      'harmless fixture\n'
    );
    assert.deepEqual(computeCoreInputDigest(root), before);
    fs.appendFileSync(path.join(root, 'ruangkit-core/vendor/rumqttc/src/lib.rs'), '// production change\n');
    assert.notEqual(computeCoreInputDigest(root).digest, before.digest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('missing required inputs, missing include references, symlinks and unknown compile-time env fail closed', () => {
  const first = makeFixtureRepo();
  try {
    fs.rmSync(path.join(first.root, 'ruangkit-core/Cargo.lock'));
    assert.throws(() => listCoreBuildInputs(first.root), /Required Core build input is missing: ruangkit-core\/Cargo.lock/);
  } finally {
    fs.rmSync(first.root, { recursive: true, force: true });
  }
  const second = makeFixtureRepo();
  try {
    fs.rmSync(path.join(second.root, 'ruangkit-core/assets/data.txt'));
    assert.throws(() => listCoreBuildInputs(second.root), /Required Core build input is missing: ruangkit-core\/assets\/data.txt/);
  } finally {
    fs.rmSync(second.root, { recursive: true, force: true });
  }
  const third = makeFixtureRepo();
  try {
    fs.rmSync(path.join(third.root, 'ruangkit-core/assets/data.txt'));
    fs.symlinkSync('../src/lib.rs', path.join(third.root, 'ruangkit-core/assets/data.txt'));
    assert.throws(() => listCoreBuildInputs(third.root), /must not be a symbolic link/);
  } finally {
    fs.rmSync(third.root, { recursive: true, force: true });
  }
  const fourth = makeFixtureRepo();
  try {
    fs.appendFileSync(
      path.join(fourth.root, 'ruangkit-core/src/lib.rs'),
      'pub const UNKNOWN: Option<&str> = option_env!("UNREVIEWED_ENV");\n'
    );
    assert.throws(() => listCoreBuildInputs(fourth.root), /Unknown compile-time environment input UNREVIEWED_ENV/);
  } finally {
    fs.rmSync(fourth.root, { recursive: true, force: true });
  }
});

test('trusted build wrapper captures Cargo artifact, binds config/env and verifies fresh provenance', () => {
  const { root, fakeCargo } = makeFixtureRepo();
  try {
    const result = build(root, fakeCargo, {
      env: baseEnv({ CORE_SIGNING_PUBLIC_KEY: 'public-fixture-key', RUSTFLAGS: '-C opt-level=0' }),
      profile: 'release',
      features: ['extra'],
    });
    assert.equal(result.manifest.schemaVersion, PROVENANCE_SCHEMA_VERSION);
    assert.equal(result.manifest.buildTool, BUILD_TOOL_ID);
    assert.equal(result.manifest.version, '1.3.0');
    assert.equal(result.manifest.target, TARGET);
    assert.equal(result.manifest.abi, 'gnu');
    assert.equal(result.manifest.profile, 'release');
    assert.deepEqual(result.manifest.features, ['extra']);
    assert.equal(result.manifest.rustflags, '-C opt-level=0');
    assert.deepEqual(result.manifest.compileTimeEnv, { CORE_SIGNING_PUBLIC_KEY: 'public-fixture-key' });
    assert.match(result.manifest.sourceDigest, /^[0-9a-f]{64}$/);
    assert.match(result.manifest.inputDigest, /^[0-9a-f]{64}$/);
    assert.equal(result.manifest.inputFileCount, listCoreBuildInputs(root).length);
    assert.equal(result.manifest.snapshotId, `snapshot:${result.manifest.sourceDigest}`);
    assert.ok(fs.existsSync(defaultProvenancePath(result.binaryPath)));
    const buildEnv = baseEnv({ CORE_SIGNING_PUBLIC_KEY: 'public-fixture-key', RUSTFLAGS: '-C opt-level=0' });
    assert.deepEqual(
      verify(root, result.binaryPath, {
        provenancePath: result.provenancePath,
        env: buildEnv,
        expectedProfile: 'release',
        expectedFeatures: ['extra'],
      }).errors,
      []
    );
    const wrongProfile = verify(root, result.binaryPath, {
      provenancePath: result.provenancePath,
      env: buildEnv,
      expectedProfile: 'debug',
      expectedFeatures: ['extra'],
    });
    assert.match(wrongProfile.errors.join('\n'), /profile mismatch/);
    const wrongFeatures = verify(root, result.binaryPath, {
      provenancePath: result.provenancePath,
      env: buildEnv,
      expectedProfile: 'release',
      expectedFeatures: [],
    });
    assert.match(wrongFeatures.errors.join('\n'), /features mismatch/);
    const wrongEnv = verify(root, result.binaryPath, {
      provenancePath: result.provenancePath,
      env: baseEnv({ RUSTFLAGS: '-C opt-level=0' }),
      expectedProfile: 'release',
      expectedFeatures: ['extra'],
    });
    assert.match(wrongEnv.errors.join('\n'), /compile-time environment mismatch for CORE_SIGNING_PUBLIC_KEY/);
    const wrongFlags = verify(root, result.binaryPath, {
      provenancePath: result.provenancePath,
      env: baseEnv({ CORE_SIGNING_PUBLIC_KEY: 'public-fixture-key' }),
      expectedProfile: 'release',
      expectedFeatures: ['extra'],
    });
    assert.match(wrongFlags.errors.join('\n'), /RUSTFLAGS mismatch/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('stale same-version source change, tamper and post-hoc stamping fail', () => {
  const { root, fakeCargo } = makeFixtureRepo();
  try {
    const result = build(root, fakeCargo);
    assert.deepEqual(verify(root, result.binaryPath, { provenancePath: result.provenancePath }).errors, []);
    fs.appendFileSync(path.join(root, 'ruangkit-core/src/lib.rs'), '// same version source change\n');
    assert.match(
      verify(root, result.binaryPath, { provenancePath: result.provenancePath }).errors.join('\n'),
      /provenance is stale/
    );
    const stampAttempt = spawnSync(
      process.execPath,
      [scriptPath, 'build', '--root', root, '--binary', result.binaryPath],
      { encoding: 'utf8', env: baseEnv({ CARGO: fakeCargo }) }
    );
    assert.equal(stampAttempt.status, 2);
    assert.match(stampAttempt.stderr, /build does not accept --binary/);
    assert.match(
      verify(root, result.binaryPath, { provenancePath: result.provenancePath }).errors.join('\n'),
      /provenance is stale/
    );
    fs.writeFileSync(result.binaryPath, 'tampered-binary');
    assert.match(
      verify(root, result.binaryPath, { provenancePath: result.provenancePath }).errors.join('\n'),
      /binary SHA-256 mismatch/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('build wrapper fails closed on cargo failure, source mutation during build and artifact overwrite', () => {
  const { root, fakeCargo } = makeFixtureRepo();
  try {
    const failedDir = path.join(root, 'artifacts', 'failed');
    assert.throws(
      () => build(root, fakeCargo, { artifactDir: failedDir, env: baseEnv({ RK_FAKE_FAIL: '1' }) }),
      /Cargo build failed \(7\)/
    );
    assert.equal(fs.existsSync(failedDir), false);

    const mutatedDir = path.join(root, 'artifacts', 'mutated');
    assert.throws(
      () =>
        build(root, fakeCargo, {
          artifactDir: mutatedDir,
          env: baseEnv({ RK_FAKE_MUTATE: path.join(root, 'ruangkit-core/src/lib.rs') }),
        }),
      /Core build inputs changed during build/
    );
    assert.equal(fs.existsSync(mutatedDir), false);

    const good = build(root, fakeCargo);
    assert.throws(
      () => build(root, fakeCargo, { artifactDir: good.artifactDir }),
      /Artifact directory already exists; refusing to overwrite/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('manifest tampering and incompatible target are rejected', () => {
  const { root, fakeCargo } = makeFixtureRepo();
  try {
    const result = build(root, fakeCargo);
    const original = fs.readFileSync(result.provenancePath, 'utf8');
    for (const badTarget of ['aarch64-apple-darwin', 'x86_64-unknown-linux-musl', 'x86_64-pc-windows-msvc']) {
      const manifest = JSON.parse(original);
      manifest.target = badTarget;
      manifest.abi = badTarget.split('-').at(-1);
      fs.writeFileSync(result.provenancePath, JSON.stringify(manifest));
      assert.match(
        verify(root, result.binaryPath, { provenancePath: result.provenancePath }).errors.join('\n'),
        /target is incompatible/,
        badTarget
      );
    }
    fs.writeFileSync(result.provenancePath, original);
    const manifest = JSON.parse(original);
    manifest.features = ['arbitrary'];
    fs.writeFileSync(result.provenancePath, JSON.stringify(manifest));
    const errors = verify(root, result.binaryPath, { provenancePath: result.provenancePath }).errors.join('\n');
    assert.match(errors, /features mismatch/);
    assert.match(errors, /build configuration digest mismatch/);
    fs.writeFileSync(result.provenancePath, original);
    assert.deepEqual(verify(root, result.binaryPath, { provenancePath: result.provenancePath }).errors, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CLI digest/build/verify use the trusted wrapper and fail closed on missing manifests', () => {
  const { root, fakeCargo } = makeFixtureRepo();
  try {
    const digest = spawnSync(process.execPath, [scriptPath, 'digest', '--root', root], {
      encoding: 'utf8',
      env: baseEnv(),
    });
    assert.equal(digest.status, 0, digest.stderr);
    const parsedDigest = JSON.parse(digest.stdout);
    assert.equal(parsedDigest.digest, computeCoreInputDigest(root).digest);

    const artifactDir = path.join(root, 'artifacts', 'cli-build');
    const built = spawnSync(
      process.execPath,
      [scriptPath, 'build', '--root', root, '--profile', 'debug', '--artifact-dir', artifactDir],
      { encoding: 'utf8', env: baseEnv({ CARGO: fakeCargo }) }
    );
    assert.equal(built.status, 0, built.stderr);
    const lines = built.stdout.trim().split('\n');
    const summary = JSON.parse(lines.at(-1));
    assert.equal(summary.artifactDir, artifactDir);
    assert.equal(summary.manifest.sourceDigest, parsedDigest.digest);
    const verified = spawnSync(
      process.execPath,
      [scriptPath, 'verify', '--root', root, '--binary', summary.binaryPath, '--profile', 'debug'],
      { encoding: 'utf8', env: baseEnv() }
    );
    assert.equal(verified.status, 0, verified.stderr);
    const missing = spawnSync(
      process.execPath,
      [scriptPath, 'verify', '--root', root, '--binary', path.join(root, 'missing-core')],
      { encoding: 'utf8', env: baseEnv() }
    );
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /provenance verification failed/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('identical build inputs produce deterministic manifests', () => {
  const { root, fakeCargo } = makeFixtureRepo();
  try {
    const first = build(root, fakeCargo);
    const second = build(root, fakeCargo);
    assert.deepEqual(first.manifest, second.manifest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
