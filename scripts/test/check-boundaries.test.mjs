import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  checkCargoBoundaries,
  checkTsBoundaries,
  checkWorkspaceBoundaries,
} from '../check-boundaries.mjs';
import {
  analyzeModuleSpecifiers,
  loadTsGraph,
  packageManifests,
} from '../lib/project-graph.mjs';

function cargoFixture(overrides = {}) {
  const workspaceNames = [
    'ruangkit-core',
    'rk-domain',
    'rk-security',
    'rk-storage',
    'rk-adapter-tuya-local',
    'rk-adapter-tuya-cloud',
    'rk-adapter-zigbee',
    'rk-mqtt',
    'rk-integration-ha',
    'rk-application',
    'rk-integration-northbound',
  ];
  const deps = {
    'ruangkit-core': [
      { name: 'rk-domain', kind: null },
      { name: 'rk-security', kind: null },
      { name: 'rk-storage', kind: null },
      { name: 'rk-adapter-tuya-local', kind: null },
      { name: 'rk-adapter-tuya-cloud', kind: null },
      { name: 'rk-adapter-zigbee', kind: null },
      { name: 'rk-mqtt', kind: null },
      { name: 'rk-integration-ha', kind: null },
      { name: 'rk-application', kind: null },
      { name: 'rk-integration-northbound', kind: null },
      { name: 'http-body-util', kind: 'dev' },
      { name: 'tokio-test', kind: 'dev' },
    ],
    'rk-domain': [],
    'rk-security': [],
    'rk-adapter-tuya-local': [],
    'rk-adapter-tuya-cloud': [],
    'rk-adapter-zigbee': [{ name: 'rk-domain', kind: null }],
    'rk-mqtt': [],
    'rk-integration-ha': [{ name: 'rk-domain', kind: null }],
    'rk-application': [
      { name: 'rk-domain', kind: null },
      { name: 'rk-storage', kind: 'dev' },
      { name: 'rusqlite', kind: 'dev' },
      { name: 'secrecy', kind: 'dev' },
      { name: 'serde_json', kind: 'dev' },
      { name: 'tokio', kind: 'dev' },
    ],
    'rk-storage': [
      { name: 'rk-domain', kind: null },
      { name: 'rk-security', kind: null },
      { name: 'rk-adapter-zigbee', kind: null },
      { name: 'tempfile', kind: 'dev' },
    ],
    'rk-integration-northbound': [
      { name: 'rk-domain', kind: null },
      { name: 'rk-storage', kind: null },
      { name: 'rk-mqtt', kind: null },
      { name: 'rk-integration-ha', kind: null },
      { name: 'rk-application', kind: null },
    ],
    ...overrides,
  };
  const workspacePackages = new Map();
  const packages = [];
  const resolveNodes = [];
  const externalIds = new Map();
  for (const name of workspaceNames) {
    const id = `ws:${name}`;
    workspacePackages.set(name, { id, name, dependencies: deps[name] || [] });
    packages.push({ id, name });
    resolveNodes.push({
      id,
      deps: (deps[name] || []).map((dep) => ({
        name: dep.name,
        pkg: dep.name.startsWith('rk-') || dep.name === 'ruangkit-core'
          ? `ws:${dep.name}`
          : (() => {
              if (!externalIds.has(dep.name)) {
                externalIds.set(dep.name, `ext:${dep.name}`);
                packages.push({ id: `ext:${dep.name}`, name: dep.name });
              }
              return externalIds.get(dep.name);
            })(),
        dep_kinds: [{ kind: dep.kind || null, target: null }],
      })),
    });
  }
  for (const [name, id] of externalIds) {
    resolveNodes.push({ id, deps: [] });
    if (name === 'tempfile') {
      // no external transitive deps needed
    }
  }
  const internalEdges = new Map();
  const internalDevEdges = new Map();
  for (const name of workspaceNames) {
    internalEdges.set(name, new Set());
    internalDevEdges.set(name, new Set());
  }
  for (const [name, list] of Object.entries(deps)) {
    if (!workspacePackages.has(name)) continue;
    for (const dep of list || []) {
      if (!workspacePackages.has(dep.name)) continue;
      if (dep.kind === 'dev') internalDevEdges.get(name).add(dep.name);
      else internalEdges.get(name).add(dep.name);
    }
  }
  return {
    workspacePackages,
    internalEdges,
    internalDevEdges,
    metadata: { packages, resolve: { nodes: resolveNodes } },
  };
}

function tsFixture(files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-boundaries-'));
  const defaults = {
    'package.json': JSON.stringify({
      name: 'ruangkit',
      private: true,
      devDependencies: { mqtt: '^5.17.0', typescript: '^7.0.2' },
    }),
    'apps/web/package.json': JSON.stringify({
      name: '@ruangkit/web',
      dependencies: { '@ruangkit/contracts': '1.0.0', react: '^19.0.0' },
    }),
    'apps/server/package.json': JSON.stringify({
      name: '@ruangkit/server',
      dependencies: { '@ruangkit/contracts': '1.0.0', express: '^4.0.0' },
    }),
    'packages/contracts/package.json': JSON.stringify({
      name: '@ruangkit/contracts',
      version: '1.0.0',
    }),
    'tsconfig.json': JSON.stringify({
      files: [],
      references: [
        { path: './packages/contracts/tsconfig.json' },
        { path: './apps/web/tsconfig.json' },
        { path: './apps/server/tsconfig.json' },
      ],
    }),
    'apps/web/tsconfig.json': JSON.stringify({
      references: [{ path: '../../packages/contracts/tsconfig.json' }],
    }),
    'apps/server/tsconfig.json': JSON.stringify({
      references: [{ path: '../../packages/contracts/tsconfig.json' }],
    }),
    'packages/contracts/tsconfig.json': JSON.stringify({ compilerOptions: {} }),
    'packages/contracts/src/index.ts': "export { api } from './standards.ts';\n",
    'packages/contracts/src/standards.ts': 'export const api = 1;\n',
    'packages/contracts/src/internal.ts': 'export const secret = 1;\n',
    'packages/contracts/test/standards.test.ts': "import { api } from '../src/index.ts';\nvoid api;\n",
    'apps/web/src/shared/helper.ts': 'export const helper = 1;\n',
    'apps/web/src/features/dashboard/DashboardView.tsx': [
      "import { api } from '@ruangkit/contracts';",
      "import { helper } from '@/shared/helper.ts';",
      "const local = import('./local.ts');",
      "const legacy = require('./legacy.cjs');",
      'void api; void helper; void local; void legacy;',
      '',
    ].join('\n'),
    'apps/web/src/features/dashboard/local.ts': 'export const local = 1;\n',
    'apps/web/src/features/dashboard/legacy.cjs': 'module.exports = 1;\n',
    'apps/web/src/features/devices/DevicesView.tsx': 'export const DevicesView = 1;\n',
    'apps/web/src/features/devices/internal.ts': 'export const x = 1;\n',
    'apps/web/src/features/hardware/internal.ts': 'export type Y = string;\n',
    'apps/server/src/features/auth/AuthUseCases.ts': "import type { api } from '@ruangkit/contracts';\nexport type A = typeof api;\n",
    'scripts/tool.mjs': "import mqtt from 'mqtt';\nvoid mqtt;\n",
    ...files,
  };
  try {
    for (const [relative, content] of Object.entries(defaults)) {
      if (content === null) continue;
      const absolute = path.join(root, relative);
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, content);
    }
    return root;
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function checkFixture(files, mutate = null) {
  const root = tsFixture(files);
  try {
    if (mutate) mutate(root);
    const graph = loadTsGraph(root);
    const manifests = packageManifests(root);
    return { errors: checkTsBoundaries(graph, manifests, { root }), graph, manifests, root };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('real TypeScript AST parser covers named/type exports, dynamic imports, require and import-equals', () => {
  const result = analyzeModuleSpecifiers(
    'sample.tsx',
    [
      "import type { X } from './x';",
      "export * from './star';",
      "export * as ns from './ns';",
      "export { A, B as C } from './named';",
      "export type { D } from './type';",
      "export type * from './typestar';",
      "import legacy = require('./equals');",
      "const dyn = import('./dyn');",
      "const cjs = require('./cjs');",
      'const bad = import(name);',
      "const words = \"import('./not-real')\";",
      'const view = <div data-note="export * from \'./also-not-real\'" />;',
      '',
    ].join('\n')
  );
  assert.deepEqual(result.specifiers.sort(), [
    './cjs', './dyn', './equals', './named', './ns', './star', './type', './typestar', './x',
  ]);
  assert.equal(result.unresolved.length, 1);
  assert.equal(result.unresolved[0].kind, 'dynamic-import');
});

test('real parser/resolver fixture passes valid public contract, alias, literal dynamic and require imports', () => {
  const { errors } = checkFixture();
  assert.deepEqual(errors, []);
});

test('named and type re-exports across web features are rejected', () => {
  const { errors } = checkFixture({
    'apps/web/src/features/dashboard/reexports.ts': [
      "export { x } from '../devices/internal.ts';",
      "export type { Y } from '../hardware/internal.ts';",
      '',
    ].join('\n'),
  });
  const joined = errors.join('\n');
  assert.match(joined, /web feature "dashboard" deep-imports "devices"/);
  assert.match(joined, /web feature "dashboard" deep-imports "hardware"/);
});

test('workspace package edges, unknown packages, subpaths, direct contract internals, and declaration checks are enforced', () => {
  const { errors } = checkFixture({
    'apps/web/package.json': JSON.stringify({
      name: '@ruangkit/web',
      dependencies: {
        '@ruangkit/contracts': '1.0.0',
        '@ruangkit/server': '1.0.0',
      },
    }),
    'apps/web/src/features/dashboard/cross.ts': [
      "import 'x' from '@ruangkit/server';",
      "import 'x' from '@ruangkit/mystery';",
      "import 'x' from '@ruangkit/contracts/internal';",
      "import 'x' from '../../../../../packages/contracts/src/standards.ts';",
      '',
    ].join('\n').replaceAll("import 'x'", 'import x'),
  });
  const joined = errors.join('\n');
  assert.match(joined, /prohibited workspace package edge @ruangkit\/web -> @ruangkit\/server/);
  assert.match(joined, /unknown workspace package "@ruangkit\/mystery"/);
  assert.match(joined, /unsupported workspace package subpath "@ruangkit\/contracts\/internal"/);
  assert.match(joined, /imports contracts internals directly/);
});

test('undeclared workspace/external dependencies and unknown workspace manifests are rejected', () => {
  const { errors } = checkFixture({
    'apps/web/package.json': JSON.stringify({ name: '@ruangkit/web', dependencies: {} }),
    'apps/server/package.json': JSON.stringify({
      name: '@ruangkit/server',
      dependencies: { '@ruangkit/contracts': '1.0.0', '@ruangkit/unknown': '1.0.0' },
    }),
    'apps/web/src/features/dashboard/undeclared.ts': [
      "import { api } from '@ruangkit/contracts';",
      "import leftPad from 'left-pad';",
      'void api; void leftPad;',
      '',
    ].join('\n'),
    'package.json': JSON.stringify({ name: 'ruangkit', private: true }),
  });
  const joined = errors.join('\n');
  assert.match(joined, /imports undeclared workspace dependency "@ruangkit\/contracts"/);
  assert.match(joined, /imports undeclared dependency "left-pad"/);
  assert.match(joined, /imports undeclared dependency "mqtt"/);
  assert.match(joined, /declares unknown workspace dependency "@ruangkit\/unknown"/);
});

test('non-literal dynamic imports and require targets are explicitly rejected', () => {
  const { errors } = checkFixture({
    'apps/web/src/features/dashboard/dynamic.ts': [
      'export function load(name: string) {',
      '  return [import(name), import(`./${name}`), require(name)];',
      '}',
      '',
    ].join('\n'),
  });
  const joined = errors.join('\n');
  assert.match(joined, /non-literal dynamic-import target/);
  assert.match(joined, /non-literal require target/);
});

test('literal import-equals is resolved and still subject to feature boundaries', () => {
  const { errors } = checkFixture({
    'apps/web/src/features/dashboard/equals.ts': "import internal = require('../devices/internal.ts');\nvoid internal;\n",
  });
  assert.match(errors.join('\n'), /web feature "dashboard" deep-imports "devices"/);
});

test('file and package-level cycles are rejected', () => {
  const { errors } = checkFixture({
    'apps/web/src/features/dashboard/a.ts': "import './b.ts';\n",
    'apps/web/src/features/dashboard/b.ts': "import './a.ts';\n",
    'apps/web/package.json': JSON.stringify({
      name: '@ruangkit/web',
      dependencies: { '@ruangkit/contracts': '1.0.0', '@ruangkit/server': '1.0.0' },
    }),
    'apps/server/package.json': JSON.stringify({
      name: '@ruangkit/server',
      dependencies: { '@ruangkit/contracts': '1.0.0', '@ruangkit/web': '1.0.0' },
    }),
  });
  const joined = errors.join('\n');
  assert.match(joined, /import cycle/);
  assert.match(joined, /package-level dependency cycle/);
});

test('Cargo allowed normal and explicit dev edges pass', () => {
  assert.deepEqual(checkCargoBoundaries(cargoFixture()), []);
});

test('Cargo guard rejects prohibited normal, unapproved dev, unknown, cycle, and direct forbidden dependencies', () => {
  const prohibited = cargoFixture({
    'rk-domain': [{ name: 'axum', kind: null }],
  });
  assert.match(checkCargoBoundaries(prohibited).join('\n'), /rk-domain must not depend on axum/);

  const badDev = cargoFixture({
    'rk-storage': [
      { name: 'rk-domain', kind: null },
      { name: 'rk-security', kind: null },
      { name: 'rk-adapter-zigbee', kind: null },
      { name: 'tempfile', kind: 'dev' },
      { name: 'rk-application', kind: 'dev' },
    ],
  });
  assert.match(checkCargoBoundaries(badDev).join('\n'), /prohibited dev edge rk-storage -> rk-application/);
  assert.match(checkCargoBoundaries(badDev).join('\n'), /unapproved dev dependency rk-storage -> rk-application/);

  const unknownDev = cargoFixture({
    'rk-domain': [{ name: 'serde', kind: 'dev' }],
  });
  assert.match(checkCargoBoundaries(unknownDev).join('\n'), /unapproved dev dependency rk-domain -> serde/);

  const badEdge = cargoFixture({
    'rk-adapter-tuya-local': [
      { name: 'rk-storage', kind: null },
      { name: 'rk-domain', kind: null },
    ],
  });
  assert.match(checkCargoBoundaries(badEdge).join('\n'), /prohibited edge rk-adapter-tuya-local -> rk-storage/);

  const unknown = cargoFixture({}, {});
  unknown.workspacePackages.set('rk-mystery', { id: 'ws:rk-mystery', name: 'rk-mystery', dependencies: [] });
  assert.match(checkCargoBoundaries(unknown).join('\n'), /unknown workspace member "rk-mystery"/);

  const cyclic = cargoFixture();
  cyclic.internalEdges.get('rk-domain').add('rk-security');
  cyclic.internalEdges.get('rk-security').add('rk-domain');
  assert.match(checkCargoBoundaries(cyclic).join('\n'), /dependency cycle/);
});

test('Cargo guard rejects transitive normal/build forbidden dependencies', () => {
  const graph = cargoFixture({
    'rk-domain': [
      { name: 'serde_json', kind: null },
    ],
  });
  // Add external serde_json -> axum normal edge in resolved metadata.
  const nodes = graph.metadata.resolve.nodes;
  const jsonNode = nodes.find((node) => node.id === 'ext:serde_json');
  assert.ok(jsonNode);
  jsonNode.deps.push({
    name: 'axum',
    pkg: 'ext:axum',
    dep_kinds: [{ kind: null, target: null }],
  });
  graph.metadata.packages.push({ id: 'ext:axum', name: 'axum' });
  nodes.push({ id: 'ext:axum', deps: [] });
  const errors = checkCargoBoundaries(graph).join('\n');
  assert.match(errors, /rk-domain transitively depends on forbidden crate axum/);
});

test('actual repository passes workspace boundary policy', () => {
  const errors = checkWorkspaceBoundaries(process.cwd());
  assert.deepEqual(errors, []);
});
