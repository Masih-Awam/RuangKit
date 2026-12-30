import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createCoreProvenance,
  defaultProvenancePath,
  verifyCoreProvenance,
  writeCoreProvenance,
} from '../lib/core-provenance.mjs';

const scriptPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'core-provenance.mjs'
);
const TARGET = 'x86_64-unknown-linux-gnu';

function makeFixtureRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-provenance-'));
  const write = (relative, content) => {
    const absolute = path.join(root, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
  };
  write('ruangkit-core/Cargo.toml', '[workspace]\nmembers = ["crates/rk-domain"]\n\n[package]\nname = "ruangkit-core"\nversion = "1.3.0"\n');
  write('ruangkit-core/Cargo.lock', 'version = 4\n');
  write('ruangkit-core/src/lib.rs', 'pub fn value() -> u32 { 1 }\n');
  write('ruangkit-core/crates/rk-domain/Cargo.toml', '[package]\nname = "rk-domain"\nversion = "0.1.0"\n');
  write('ruangkit-core/crates/rk-domain/src/lib.rs', 'pub const X: u32 = 1;\n');
  write('ruangkit-core/vendor/rumqttc/Cargo.toml', '[package]\nname = "rumqttc"\nversion = "0.25.1"\n');
  const binary = path.join(root, 'ruangkit-core', 'target', 'debug', 'ruangkit-core');
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.writeFileSync(binary, 'fake-core-binary-v1');
  return { root, binary };
}

function provenanceOptions(overrides = {}) {
  return {
    hostTarget: TARGET,
    target: TARGET,
    profile: 'debug',
    features: [],
    toolchain: { rustc: '1.99.0', host: TARGET },
    ...overrides,
  };
}

function verify(root, binary, extra = {}) {
  return verifyCoreProvenance(root, binary, {
    hostTarget: TARGET,
    runVersion: () => 'ruangkit-core v1.3.0',
    ...extra,
  });
}

test('valid artifact passes content provenance verification', () => {
  const { root, binary } = makeFixtureRepo();
  try {
    const { manifest, output } = writeCoreProvenance(root, binary, provenanceOptions());
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.version, '1.3.0');
    assert.equal(manifest.target, TARGET);
    assert.equal(manifest.abi, 'gnu');
    assert.equal(manifest.inputFileCount, 6);
    assert.match(manifest.snapshotId, /^snapshot:[0-9a-f]{64}$/);
    const result = verify(root, binary);
    assert.deepEqual(result.errors, []);
    assert.equal(result.provenancePath, output);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('remote copy with changed timestamps/path passes while source digest stays current', () => {
  const { root, binary } = makeFixtureRepo();
  try {
    writeCoreProvenance(root, binary, provenanceOptions());
    const copiedDir = path.join(root, 'downloaded');
    fs.mkdirSync(copiedDir);
    const copiedBinary = path.join(copiedDir, 'core-renamed');
    fs.copyFileSync(binary, copiedBinary);
    fs.copyFileSync(defaultProvenancePath(binary), defaultProvenancePath(copiedBinary));
    const old = new Date('2020-01-01T00:00:00Z');
    const future = new Date('2035-01-01T00:00:00Z');
    fs.utimesSync(copiedBinary, old, old);
    fs.utimesSync(defaultProvenancePath(copiedBinary), future, future);
    assert.deepEqual(verify(root, copiedBinary).errors, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('changed Cargo.toml or Rust source invalidates same-version artifact', () => {
  const { root, binary } = makeFixtureRepo();
  try {
    writeCoreProvenance(root, binary, provenanceOptions());
    const cargo = path.join(root, 'ruangkit-core', 'Cargo.toml');
    fs.appendFileSync(cargo, '# changed build manifest\n');
    let errors = verify(root, binary).errors.join('\n');
    assert.match(errors, /provenance is stale: source\/input digest/);

    fs.writeFileSync(cargo, '[workspace]\nmembers = ["crates/rk-domain"]\n\n[package]\nname = "ruangkit-core"\nversion = "1.3.0"\n');
    // Restore manifest but change crate source; still same version output.
    fs.writeFileSync(path.join(root, 'ruangkit-core', 'crates', 'rk-domain', 'src', 'lib.rs'), 'pub const X: u32 = 2;\n');
    errors = verify(root, binary).errors.join('\n');
    assert.match(errors, /provenance is stale/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('tampered binary, missing manifest, incompatible version and stale snapshot fail', () => {
  const { root, binary } = makeFixtureRepo();
  try {
    writeCoreProvenance(root, binary, provenanceOptions());
    fs.writeFileSync(binary, 'fake-core-binary-v2');
    assert.match(verify(root, binary).errors.join('\n'), /binary SHA-256 mismatch/);
    fs.rmSync(defaultProvenancePath(binary));
    assert.match(verify(root, binary).errors.join('\n'), /provenance manifest is missing/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  const second = makeFixtureRepo();
  try {
    writeCoreProvenance(second.root, second.binary, provenanceOptions());
    assert.match(
      verify(second.root, second.binary, { runVersion: () => 'ruangkit-core v1.2.0' }).errors.join('\n'),
      /version is incompatible/
    );
    const manifestPath = defaultProvenancePath(second.binary);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.snapshotId = 'snapshot:0000';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.match(verify(second.root, second.binary).errors.join('\n'), /snapshot identifier does not match/);
  } finally {
    fs.rmSync(second.root, { recursive: true, force: true });
  }
});

test('incompatible target OS/arch/ABI and build profile/features are rejected', () => {
  const { root, binary } = makeFixtureRepo();
  try {
    writeCoreProvenance(root, binary, provenanceOptions());
    const manifestPath = defaultProvenancePath(binary);
    const original = fs.readFileSync(manifestPath, 'utf8');
    for (const badTarget of ['aarch64-apple-darwin', 'x86_64-unknown-linux-musl', 'x86_64-pc-windows-msvc']) {
      const manifest = JSON.parse(original);
      manifest.target = badTarget;
      manifest.abi = badTarget.split('-').at(-1);
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));
      assert.match(verify(root, binary).errors.join('\n'), /target is incompatible/, badTarget);
    }
    fs.writeFileSync(manifestPath, original);
    assert.match(
      verify(root, binary, { expectedProfile: 'release' }).errors.join('\n'),
      /profile mismatch/
    );
    assert.match(
      verify(root, binary, { expectedFeatures: ['extra'] }).errors.join('\n'),
      /features mismatch/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CLI verify fails closed for missing manifest or binary', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-provenance-cli-'));
  try {
    const missing = path.join(root, 'missing-core');
    const result = spawnSync(process.execPath, [scriptPath, 'verify', '--root', root, '--binary', missing], {
      encoding: 'utf8',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /provenance verification failed/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createCoreProvenance is deterministic for identical build inputs', () => {
  const { root, binary } = makeFixtureRepo();
  try {
    const first = createCoreProvenance(root, binary, provenanceOptions());
    const second = createCoreProvenance(root, binary, provenanceOptions());
    assert.deepEqual(first, second);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
