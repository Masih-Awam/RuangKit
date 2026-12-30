import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkCargoBoundaries,
  checkTsBoundaries,
} from '../check-boundaries.mjs';

function cargoFixture(edges = {}, extraPackages = []) {
  const workspacePackages = new Map();
  const add = (name, dependencies = []) => {
    workspacePackages.set(name, { name, dependencies });
  };
  add('ruangkit-core');
  add('rk-domain');
  add('rk-security');
  add('rk-adapter-zigbee', [{ name: 'rk-domain', kind: null }]);
  add('rk-storage', [{ name: 'rk-domain', kind: null }, { name: 'rk-adapter-zigbee', kind: null }]);
  add('rk-adapter-tuya-local');
  add('rk-adapter-tuya-cloud');
  add('rk-mqtt');
  add('rk-integration-ha', [{ name: 'rk-domain', kind: null }]);
  add('rk-application', [
    { name: 'rk-domain', kind: null },
    { name: 'rk-storage', kind: 'dev' },
  ]);
  add('rk-integration-northbound', [
    { name: 'rk-domain', kind: null },
    { name: 'rk-storage', kind: null },
    { name: 'rk-mqtt', kind: null },
    { name: 'rk-integration-ha', kind: null },
    { name: 'rk-application', kind: null },
  ]);
  for (const [name, deps] of Object.entries(edges)) {
    workspacePackages.set(name, { name, dependencies: deps });
  }
  for (const pkg of extraPackages) workspacePackages.set(pkg.name, pkg);
  const internalEdges = new Map();
  for (const [name, pkg] of workspacePackages.entries()) {
    internalEdges.set(
      name,
      new Set(
        (pkg.dependencies || [])
          .filter((dep) => (dep.kind || 'normal') !== 'dev')
          .map((dep) => dep.name)
          .filter((dep) => workspacePackages.has(dep))
      )
    );
  }
  return { workspacePackages, internalEdges };
}

function tsFixture(files) {
  const fileSet = new Set(files.map((file) => file.path));
  const imports = [];
  const importsByFile = new Map();
  const externalImports = new Map();
  for (const file of files) {
    const packageName = file.path.startsWith('apps/web/')
      ? '@ruangkit/web'
      : file.path.startsWith('apps/server/')
        ? '@ruangkit/server'
        : '@ruangkit/contracts';
    const targets = [];
    for (const entry of file.imports || []) {
      if (entry.specifier.startsWith('.')) {
        const target = new URL(entry.specifier, `file:///${file.path}`).pathname.replace(/^\//, '');
        const resolved = fileSet.has(target) ? target : `${target}.ts`;
        if (fileSet.has(resolved)) {
          targets.push(resolved);
          imports.push({ from: file.path, package: packageName, specifier: entry.specifier, target: { kind: 'file', path: resolved } });
        } else {
          targets.push(null);
          imports.push({ from: file.path, package: packageName, specifier: entry.specifier, target: { kind: 'unknown', specifier: entry.specifier } });
        }
      } else if (entry.specifier.startsWith('node:')) {
        imports.push({ from: file.path, package: packageName, specifier: entry.specifier, target: { kind: 'node', name: entry.specifier } });
      } else if (entry.specifier === '@ruangkit/contracts') {
        imports.push({ from: file.path, package: packageName, specifier: entry.specifier, target: { kind: 'package', name: entry.specifier } });
      } else {
        const name = entry.specifier.startsWith('@')
          ? entry.specifier.split('/').slice(0, 2).join('/')
          : entry.specifier.split('/')[0];
        if (!externalImports.has(packageName)) externalImports.set(packageName, new Set());
        externalImports.get(packageName).add(name);
        imports.push({ from: file.path, package: packageName, specifier: entry.specifier, target: { kind: 'external', name } });
      }
    }
    importsByFile.set(file.path, targets);
  }
  return { files: files.map((file) => file.path), importsByFile, imports, externalImports };
}

const manifests = new Map([
  ['@ruangkit/web', { path: 'apps/web/package.json', json: { dependencies: { '@ruangkit/contracts': '1.0.0' } } }],
  ['@ruangkit/server', { path: 'apps/server/package.json', json: { dependencies: { '@ruangkit/contracts': '1.0.0', express: '^4.0.0' } } }],
  ['@ruangkit/contracts', { path: 'packages/contracts/package.json', json: { devDependencies: { vitest: '^5.0.0' } } }],
]);

test('allowed Cargo edges and dev-only storage edge pass', () => {
  assert.deepEqual(checkCargoBoundaries(cargoFixture()), []);
});

test('Cargo guard rejects prohibited edge, unknown member, cycle, and forbidden dependency', () => {
  const prohibited = cargoFixture({
    'rk-domain': [{ name: 'axum', kind: null }],
  });
  assert.match(checkCargoBoundaries(prohibited).join('\n'), /rk-domain must not depend on axum/);

  const badEdge = cargoFixture({
    'rk-adapter-tuya-local': [{ name: 'rk-storage', kind: null }, { name: 'rk-domain', kind: null }],
  });
  assert.match(checkCargoBoundaries(badEdge).join('\n'), /prohibited edge rk-adapter-tuya-local -> rk-storage/);

  const unknown = cargoFixture({}, [{ name: 'rk-mystery', dependencies: [] }]);
  assert.match(checkCargoBoundaries(unknown).join('\n'), /unknown workspace member "rk-mystery"/);

  const cyclic = cargoFixture();
  cyclic.internalEdges.get('rk-domain').add('rk-security');
  cyclic.internalEdges.get('rk-security').add('rk-domain');
  assert.match(checkCargoBoundaries(cyclic).join('\n'), /dependency cycle/);
});

test('TS guard allows neutral public contracts and declared dependencies', () => {
  const graph = tsFixture([
    {
      path: 'apps/web/src/app/App.tsx',
      imports: [{ specifier: '../features/dashboard/DashboardView.tsx' }, { specifier: '@ruangkit/contracts' }],
    },
    { path: 'apps/web/src/features/dashboard/DashboardView.tsx', imports: [] },
    { path: 'packages/contracts/src/index.ts', imports: [{ specifier: './iot.ts' }] },
    { path: 'packages/contracts/src/iot.ts', imports: [] },
    { path: 'apps/server/src/server.ts', imports: [{ specifier: '@ruangkit/contracts' }, { specifier: 'express' }] },
  ]);
  assert.deepEqual(checkTsBoundaries(graph, manifests), []);
});

test('TS guard rejects prohibited cross-package, feature, contract, and node imports', () => {
  const graph = tsFixture([
    { path: 'apps/web/src/app/App.tsx', imports: [{ specifier: '../../../server/src/server.ts' }] },
    { path: 'apps/web/src/features/dashboard/DashboardView.tsx', imports: [{ specifier: '../devices/DevicesView.tsx' }] },
    { path: 'apps/web/src/features/devices/DevicesView.tsx', imports: [] },
    { path: 'apps/server/src/features/installer/CoreInstallerService.ts', imports: [{ specifier: '../auth/AuthUseCases.ts' }] },
    { path: 'apps/server/src/features/auth/AuthUseCases.ts', imports: [] },
    { path: 'apps/server/src/server.ts', imports: [{ specifier: '../../web/src/app/App.tsx' }] },
    { path: 'packages/contracts/src/index.ts', imports: [{ specifier: 'node:fs' }, { specifier: 'express' }] },
  ]);
  const errors = checkTsBoundaries(graph, manifests).join('\n');
  assert.match(errors, /web must not import server/);
  assert.match(errors, /web feature "dashboard" deep-imports "devices"/);
  assert.match(errors, /server feature edge installer->auth/);
  assert.match(errors, /contracts must not import Node-only module/);
  assert.match(errors, /contracts must not import external package/);
});

test('TS guard rejects unresolved imports, undeclared dependencies, workspace protocol, and cycles', () => {
  const graph = tsFixture([
    { path: 'apps/web/src/app/App.tsx', imports: [{ specifier: './missing.ts' }, { specifier: 'right-pad' }] },
    { path: 'apps/server/src/a.ts', imports: [{ specifier: './b.ts' }] },
    { path: 'apps/server/src/b.ts', imports: [{ specifier: './a.ts' }] },
  ]);
  manifests.get('@ruangkit/web').json.dependencies['bad'] = 'workspace:*';
  const errors = checkTsBoundaries(graph, manifests).join('\n');
  assert.match(errors, /unresolved import/);
  assert.match(errors, /undeclared dependency/);
  assert.match(errors, /unsupported workspace protocol/);
  assert.match(errors, /import cycle/);
});
