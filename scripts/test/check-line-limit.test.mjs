import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  MAX_LINES,
  checkEntries,
  countLines,
  isExcludedPath,
} from '../check-line-limit.mjs';

const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'check-line-limit.mjs');

test('countLines counts LF, CRLF, trailing newline, and empty input correctly', () => {
  assert.equal(countLines(''), 0);
  assert.equal(countLines('one'), 1);
  assert.equal(countLines('one\n'), 1);
  assert.equal(countLines('one\r\n'), 1);
  assert.equal(countLines('a\nb\n'), 2);
  assert.equal(countLines('a\r\nb\r\n'), 2);
  assert.equal(countLines('a\nb'), 2);
  assert.equal(countLines('a\n\n'), 2);
  assert.equal(countLines('x\n'.repeat(MAX_LINES)), MAX_LINES);
  assert.equal(countLines('\n'.repeat(MAX_LINES)), MAX_LINES);
});

test('800 lines pass and 801 lines fail at the boundary for LF and CRLF', () => {
  const okLf = checkEntries([{ path: 'src/a.ts', text: 'x\n'.repeat(MAX_LINES) }]);
  assert.deepEqual(okLf, []);
  const failLf = checkEntries([{ path: 'src/a.ts', text: 'x\n'.repeat(MAX_LINES + 1) }]);
  assert.deepEqual(failLf, [{ path: 'src/a.ts', lines: MAX_LINES + 1 }]);
  const okCrlf = checkEntries([{ path: 'src/a.ts', text: 'x\r\n'.repeat(MAX_LINES) }]);
  assert.deepEqual(okCrlf, []);
  const failCrlf = checkEntries([{ path: 'src/a.ts', text: 'x\r\n'.repeat(MAX_LINES + 1) }]);
  assert.deepEqual(failCrlf, [{ path: 'src/a.ts', lines: MAX_LINES + 1 }]);
});

test('exclusion policy keeps executable source/test files and excludes declarative or vendor files', () => {
  assert.equal(isExcludedPath('server.ts'), false);
  assert.equal(isExcludedPath('server/infrastructure/CoreInstallerService.ts'), false);
  assert.equal(isExcludedPath('server/test/server.test.ts'), false);
  assert.equal(isExcludedPath('src/test/App.test.tsx'), false);
  assert.equal(isExcludedPath('ruangkit-core/src/api.rs'), false);
  assert.equal(isExcludedPath('ruangkit-core/test/api/brokers.rs'), false);
  assert.equal(isExcludedPath('ruangkit-core/installer/install.sh'), false);
  assert.equal(isExcludedPath('scripts/check-line-limit.mjs'), false);

  assert.equal(isExcludedPath('package.json'), true);
  assert.equal(isExcludedPath('docs/local-sqlite-persistence.md'), true);
  assert.equal(isExcludedPath('AGENTS.md'), true);
  assert.equal(isExcludedPath('ruangkit-core/Cargo.lock'), true);
  assert.equal(isExcludedPath('ruangkit-core/vendor/rumqttc/src/client.rs'), true);
  assert.equal(isExcludedPath('node_modules/pkg/index.js'), true);
  assert.equal(isExcludedPath('ruangkit-core/target/debug/build.rs'), true);
  assert.equal(isExcludedPath('dist/assets/app.js'), true);
  assert.equal(isExcludedPath('apps/server/.tsbuild/generated.d.ts'), true);
  assert.equal(isExcludedPath('test/fixtures/sample.json'), true);
  assert.equal(isExcludedPath('src/assets/logo.png'), true);
});

test('violations report violating paths with actual line counts and ignore excluded files', () => {
  const violations = checkEntries([
    { path: 'ruangkit-core/src/a.rs', text: 'x\n'.repeat(801) },
    { path: 'server/test/a.test.ts', text: 'x\n'.repeat(900) },
    { path: 'server/test/a.json', text: 'x\n'.repeat(900) },
    { path: 'ruangkit-core/src/ok.rs', text: 'x\n'.repeat(800) },
  ]);
  assert.deepEqual(violations, [
    { path: 'ruangkit-core/src/a.rs', lines: 801 },
    { path: 'server/test/a.test.ts', lines: 900 },
  ]);
});

test('CLI exits nonzero and prints violating paths, and passes compliant trees', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-lines-'));
  try {
    fs.writeFileSync(path.join(root, 'too-long.ts'), 'x\n'.repeat(801));
    const failed = spawnSync(process.execPath, [scriptPath, '--root', root], { encoding: 'utf8' });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /too-long\.ts: 801 lines \(limit 800\)/);
    assert.match(failed.stderr, /Line limit failed: 1 file/);

    fs.writeFileSync(path.join(root, 'too-long.ts'), 'x\n'.repeat(800));
    fs.writeFileSync(path.join(root, 'data.json'), 'x\n'.repeat(1000));
    const passed = spawnSync(process.execPath, [scriptPath, '--root', root], { encoding: 'utf8' });
    assert.equal(passed.status, 0);
    assert.match(passed.stdout, /Line limit passed/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
