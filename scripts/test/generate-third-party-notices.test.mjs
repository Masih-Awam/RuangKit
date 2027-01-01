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

test('collectAppDependencies excludes devDependencies and captures actual license files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-notices-app-'));
  try {
    fs.mkdirSync(path.join(tmp, 'node_modules/express'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'node_modules/react'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'node_modules/vitest'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'node_modules/express/package.json'),
      JSON.stringify({ name: 'express', version: '5.3.0', license: 'MIT' })
    );
    fs.writeFileSync(path.join(tmp, 'node_modules/express/LICENSE'), 'MIT License\nCopyright Express');
    fs.writeFileSync(
      path.join(tmp, 'node_modules/react/package.json'),
      JSON.stringify({ name: 'react', version: '19.3.1', license: 'MIT' })
    );
    fs.writeFileSync(path.join(tmp, 'node_modules/react/LICENSE'), 'MIT License\nCopyright React');
    fs.writeFileSync(
      path.join(tmp, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          'apps/server': {
            dependencies: { express: '^5.3.0', '@ruangkit/contracts': '1.0.0' },
            devDependencies: { vitest: '^5.1.2' },
          },
          'apps/web': {
            dependencies: { react: '^19.3.1' },
            devDependencies: { vitest: '^5.1.2' },
          },
          'node_modules/express': { version: '5.3.0', license: 'MIT' },
          'node_modules/react': { version: '19.3.1', license: 'MIT' },
          'node_modules/vitest': { version: '5.1.2', license: 'MIT', dev: true },
        },
      })
    );

    const items = collectAppDependencies(tmp);
    assert.deepEqual(
      items.map((i) => `${i.name}@${i.version}`),
      ['express@5.3.0', 'react@19.3.1']
    );
    const rendered = renderNoticesBundle('app', items);
    assert.match(rendered, /Copyright Express/);
    assert.match(rendered, /Copyright React/);
    assert.doesNotMatch(rendered, /vitest/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('collectCoreDependencies captures linked crates and vendored rumqttc notice', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-notices-core-'));
  try {
    const vendorDir = path.join(tmp, 'vendor/rumqttc');
    fs.mkdirSync(vendorDir, { recursive: true });
    fs.writeFileSync(path.join(vendorDir, 'Cargo.toml'), '[package]\nname = "rumqttc"\n');
    const mockMeta = {
      packages: [
        {
          id: 'rk-root',
          name: 'ruangkit-core',
          version: '1.3.0',
          source: null,
          manifest_path: path.join(tmp, 'Cargo.toml'),
        },
        {
          id: 'rumqttc-id',
          name: 'rumqttc',
          version: '0.25.1',
          source: null,
          license: 'Apache-2.0',
          authors: ['tekjar'],
          manifest_path: path.join(vendorDir, 'Cargo.toml'),
        },
      ],
      resolve: {
        root: 'rk-root',
        nodes: [
          {
            id: 'rk-root',
            deps: [{ pkg: 'rumqttc-id', dep_kinds: [{ kind: null }] }],
          },
          { id: 'rumqttc-id', deps: [] },
        ],
      },
    };
    const items = collectCoreDependencies(tmp, mockMeta);
    assert.equal(items.length, 1);
    assert.equal(items[0].name, 'rumqttc');
    const rendered = renderNoticesBundle('core', items);
    assert.match(rendered, /Vendored at ruangkit-core\/vendor\/rumqttc\//);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
