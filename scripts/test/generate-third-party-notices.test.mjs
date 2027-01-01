import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  collectAppDependencies,
  collectCoreDependencies,
  renderNoticesBundle,
} from '../generate-third-party-notices.mjs';

test('collectAppDependencies traverses @ruangkit/* workspace deps and installed peerDependencies', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-notices-app-'));
  try {
    for (const pkg of ['express', 'react', 'zod', 'picomatch', 'vitest']) {
      fs.mkdirSync(path.join(tmp, 'node_modules', pkg), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, 'node_modules', pkg, 'package.json'),
        JSON.stringify({ name: pkg, version: '1.0.0', license: 'MIT' })
      );
      fs.writeFileSync(path.join(tmp, 'node_modules', pkg, 'LICENSE'), `MIT License\nCopyright ${pkg}`);
    }
    fs.writeFileSync(
      path.join(tmp, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          'apps/server': {
            dependencies: { express: '^1.0.0', '@ruangkit/contracts': '1.0.0' },
            devDependencies: { vitest: '^1.0.0' },
          },
          'apps/web': {
            dependencies: { react: '^1.0.0' },
            devDependencies: { vitest: '^1.0.0' },
          },
          'packages/contracts': {
            name: '@ruangkit/contracts',
            dependencies: { zod: '^1.0.0' },
          },
          'node_modules/express': {
            version: '1.0.0',
            license: 'MIT',
            peerDependencies: { picomatch: '^1.0.0', 'uninstalled-peer': '^1.0.0' },
          },
          'node_modules/react': { version: '1.0.0', license: 'MIT' },
          'node_modules/zod': { version: '1.0.0', license: 'MIT' },
          'node_modules/picomatch': { version: '1.0.0', license: 'MIT' },
          'node_modules/vitest': { version: '1.0.0', license: 'MIT', dev: true },
        },
      })
    );

    const items = collectAppDependencies(tmp);
    assert.deepEqual(
      items.map((i) => `${i.name}@${i.version}`),
      ['express@1.0.0', 'picomatch@1.0.0', 'react@1.0.0', 'zod@1.0.0']
    );
    const rendered = renderNoticesBundle('app', items);
    assert.match(rendered, /Copyright zod/);
    assert.match(rendered, /Copyright picomatch/);
    assert.doesNotMatch(rendered, /vitest/);
    assert.doesNotMatch(rendered, /uninstalled-peer/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('collectCoreDependencies resolves sibling repo licenses, MIT/Unlicense/Apache fallbacks, and rumqttc notice', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-notices-core-'));
  try {
    fs.writeFileSync(path.join(tmp, 'LICENSE'), 'Apache License\nVersion 2.0\nEND OF TERMS AND CONDITIONS\n');
    const vendorDir = path.join(tmp, 'vendor/rumqttc');
    const ratatuiDir = path.join(tmp, 'deps/ratatui');
    const terminaDir = path.join(tmp, 'deps/ratatui-termina');
    const govDir = path.join(tmp, 'deps/governor');
    const pharosDir = path.join(tmp, 'deps/pharos');
    for (const d of [vendorDir, ratatuiDir, terminaDir, govDir, pharosDir]) {
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'Cargo.toml'), '[package]\n');
    }
    fs.writeFileSync(path.join(ratatuiDir, 'LICENSE'), 'MIT License\nCopyright Ratatui');

    const mockMeta = {
      packages: [
        { id: 'rk', name: 'ruangkit-core', version: '1.3.0', source: null, manifest_path: path.join(tmp, 'Cargo.toml') },
        { id: 'rumqttc', name: 'rumqttc', version: '0.25.1', source: null, license: 'Apache-2.0', authors: ['tekjar'], manifest_path: path.join(vendorDir, 'Cargo.toml') },
        { id: 'ratatui', name: 'ratatui', version: '0.30.2', source: 'registry', license: 'MIT', repository: 'https://github.com/ratatui/ratatui', manifest_path: path.join(ratatuiDir, 'Cargo.toml') },
        { id: 'termina', name: 'ratatui-termina', version: '0.1.0', source: 'registry', license: 'MIT', repository: 'https://github.com/ratatui/ratatui', manifest_path: path.join(terminaDir, 'Cargo.toml') },
        { id: 'gov', name: 'governor', version: '0.10.4', source: 'registry', license: 'MIT', authors: ['Andreas Fuchs'], manifest_path: path.join(govDir, 'Cargo.toml') },
        { id: 'pharos', name: 'pharos', version: '0.5.3', source: 'registry', license: 'Unlicense', manifest_path: path.join(pharosDir, 'Cargo.toml') },
      ],
      resolve: {
        root: 'rk',
        nodes: [
          {
            id: 'rk',
            deps: [
              { pkg: 'rumqttc', dep_kinds: [{ kind: null }] },
              { pkg: 'ratatui', dep_kinds: [{ kind: null }] },
              { pkg: 'termina', dep_kinds: [{ kind: null }] },
              { pkg: 'gov', dep_kinds: [{ kind: null }] },
              { pkg: 'pharos', dep_kinds: [{ kind: null }] },
            ],
          },
          { id: 'rumqttc', deps: [] },
          { id: 'ratatui', deps: [] },
          { id: 'termina', deps: [] },
          { id: 'gov', deps: [] },
          { id: 'pharos', deps: [] },
        ],
      },
    };

    const items = collectCoreDependencies(tmp, mockMeta);
    assert.equal(items.length, 5);
    const rendered = renderNoticesBundle('core', items);
    assert.match(rendered, /Vendored at ruangkit-core\/vendor\/rumqttc\//);
    assert.match(rendered, /Copyright Ratatui/);
    assert.match(rendered, /Copyright \(c\) Andreas Fuchs/);
    assert.match(rendered, /released into the public domain/);
    assert.doesNotMatch(rendered, /No separate LICENSE/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
