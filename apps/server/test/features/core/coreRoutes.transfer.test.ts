import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { registerTuyaCloudRoutes, registerTuyaIrRoutes, type CoreRouteDeps } from '../../../src/features/core/coreRoutes.ts';
import type { TracedRequest } from '../../../src/app/http.ts';

async function startProxyApp(client: Record<string, unknown>, revokedUsers = new Set<string>()) {
  const app = express();
  app.use(express.json({ limit: '512kb' }));
  app.use((req, _res, next) => {
    (req as TracedRequest).traceparent = 'tp-proxy-test';
    next();
  });
  const deps: CoreRouteDeps = {
    auth: {
      authenticateBearer: async (token: string) => {
        if (token === 'admin') return { id: 'u1', role: 'Administrator' } as never;
        if (token === 'collaborator') return { id: 'u-collab', role: 'Member' } as never;
        if (token === 'outsider') return { id: 'u-outsider', role: 'Administrator' } as never;
        if (token === 'other-admin') return { id: 'u2', role: 'Administrator' } as never;
        return null;
      },
    } as CoreRouteDeps['auth'],
    workspaceRepo: {
      getMemberRole: async (workspaceId: string, userId: string) => {
        if (revokedUsers.has(userId)) return null;
        if (workspaceId === 'u1' && userId === 'u1') return 'owner';
        if (workspaceId === 'u1' && userId === 'u-collab') return 'collaborator';
        if (workspaceId === userId) return 'owner';
        return null;
      },
    } as CoreRouteDeps['workspaceRepo'],
    coreRegistry: {
      getOwnerId: (coreId: string) => (coreId === 'c1' ? 'u1' : undefined),
      getClient: (coreId: string) => (coreId === 'c1' ? client as never : undefined),
    } as CoreRouteDeps['coreRegistry'],
    traceLogger: { getByTraceId: async () => undefined } as CoreRouteDeps['traceLogger'],
  };
  registerTuyaIrRoutes(app, deps);
  registerTuyaCloudRoutes(app, deps);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = err && typeof err === 'object' && 'status' in err && typeof err.status === 'number' ? err.status : 500;
    const detail = err instanceof Error ? err.message : 'error';
    res.status(status).json({ detail });
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const port = (server.address() as AddressInfo).port;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

const library = {
  format: 'ruangkit-ir-library',
  schemaVersion: 1,
  exportedAt: '2026-12-31T00:00:00.000Z',
  remotes: [{ name: 'AC', commands: [{ commandName: 'Power', profile: 'wifi_system_dp201_202_v1', encodingFormat: 'wifi_system_dp_base64_v1', rawCode: 'AQIDBA==' }] }],
};
const summary = {
  ok: true, dryRun: true, mode: 'reject', deviceId: 'd_0123456789abcdef01234567',
  createdRemotes: 1, reusedRemotes: 0, createdCommands: 1, updatedCommands: 0, skippedCommands: 0,
  conflictCount: 0, conflicts: [], rawIncluded: false, transmitted: false,
};

describe('server/features/core/coreRoutes transfer and Cloud proxies', () => {
  afterEach(() => vi.restoreAllMocks());

  it('proxies admin IR export/import/preview and preserves metadata and download headers', async () => {
    const client = {
      tuyaIrRequest: vi.fn(async (method: string, path: string, body: unknown) => ({
        status: 200,
        data: path.endsWith('/export') ? library : summary,
        method, body,
      })),
    };
    const revokedUsers = new Set<string>();
    const { server, baseUrl } = await startProxyApp(client, revokedUsers);
    try {
      const deviceId = 'd_0123456789abcdef01234567';
      expect((await fetch(`${baseUrl}/api/cores/c1/tuya/ir/export`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ deviceId }),
      })).status).toBe(401);
      expect((await fetch(`${baseUrl}/api/cores/c1/tuya/ir/export`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer outsider', 'x-workspace-id': 'u1' },
        body: JSON.stringify({ deviceId }),
      })).status).toBe(403);
      expect((await fetch(`${baseUrl}/api/cores/c1/tuya/ir/export`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer collaborator', 'x-workspace-id': 'u1' },
        body: JSON.stringify({ deviceId }),
      })).status).toBe(200);
      revokedUsers.add('u-collab');
      expect((await fetch(`${baseUrl}/api/cores/c1/tuya/ir/export`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer collaborator', 'x-workspace-id': 'u1' },
        body: JSON.stringify({ deviceId }),
      })).status).toBe(403);
      revokedUsers.delete('u-collab');
      expect((await fetch(`${baseUrl}/api/cores/c1/tuya/ir/export`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer other-admin' },
        body: JSON.stringify({ deviceId }),
      })).status).toBe(404);
      const exported = await fetch(`${baseUrl}/api/cores/c1/tuya/ir/export`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer admin' },
        body: JSON.stringify({ deviceId }),
      });
      expect(exported.status).toBe(200);
      expect(exported.headers.get('content-disposition')).toContain('attachment');
      expect(exported.headers.get('cache-control')).toBe('no-store');
      expect(await exported.json()).toEqual(library);
      expect(client.tuyaIrRequest).toHaveBeenLastCalledWith(
        'POST', '/api/v1/tuya/local/ir/export', { deviceId }, 'tp-proxy-test'
      );
      const importBody = { deviceId, libraryBase64: 'AQID', dryRun: false, onConflict: 'skip' };
      const imported = await fetch(`${baseUrl}/api/cores/c1/tuya/ir/import`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer admin' },
        body: JSON.stringify(importBody),
      });
      expect(imported.status).toBe(200);
      expect(await imported.json()).toEqual(summary);
      expect(client.tuyaIrRequest).toHaveBeenLastCalledWith(
        'POST', '/api/v1/tuya/local/ir/import', importBody, 'tp-proxy-test'
      );
      const previewBody = { ...importBody, dryRun: true };
      const preview = await fetch(`${baseUrl}/api/cores/c1/tuya/ir/import/preview`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer admin' },
        body: JSON.stringify(previewBody),
      });
      expect(preview.status).toBe(200);
      expect(client.tuyaIrRequest).toHaveBeenLastCalledWith(
        'POST', '/api/v1/tuya/local/ir/import/preview', previewBody, 'tp-proxy-test'
      );
      client.tuyaIrRequest.mockRejectedValueOnce(Object.assign(new Error('Conflict'), { status: 409 }));
      const rejected = await fetch(`${baseUrl}/api/cores/c1/tuya/ir/import`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer admin' },
        body: JSON.stringify(importBody),
      });
      expect(rejected.status).toBe(409);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('proxies explicit Cloud manual actions with admin/owner checks and no automatic calls', async () => {
    const client = {
      tuyaCloudRequest: vi.fn(async (method: string, path: string, body: unknown) => ({
        status: path.endsWith('/sync') ? 202 : 200,
        data: { method, path, body },
      })),
    };
    const revokedUsers = new Set<string>();
    const { server, baseUrl } = await startProxyApp(client, revokedUsers);
    try {
      const canonical = 'd_0123456789abcdef01234567';
      expect((await fetch(`${baseUrl}/api/cores/c1/tuya/cloud/usage`)).status).toBe(401);
      expect((await fetch(`${baseUrl}/api/cores/c1/tuya/cloud/usage`, {
        headers: { authorization: 'Bearer outsider', 'x-workspace-id': 'u1' },
      })).status).toBe(403);
      expect((await fetch(`${baseUrl}/api/cores/c1/tuya/cloud/usage`, {
        headers: { authorization: 'Bearer collaborator', 'x-workspace-id': 'u1' },
      })).status).toBe(200);
      revokedUsers.add('u-collab');
      expect((await fetch(`${baseUrl}/api/cores/c1/tuya/cloud/usage`, {
        headers: { authorization: 'Bearer collaborator', 'x-workspace-id': 'u1' },
      })).status).toBe(403);
      revokedUsers.delete('u-collab');
      expect((await fetch(`${baseUrl}/api/cores/c1/tuya/cloud/usage`, {
        headers: { authorization: 'Bearer other-admin' },
      })).status).toBe(404);
      expect(client.tuyaCloudRequest).toHaveBeenCalledTimes(1);
      const usage = await fetch(`${baseUrl}/api/cores/c1/tuya/cloud/usage`, {
        headers: { authorization: 'Bearer admin' },
      });
      expect(usage.status).toBe(200);
      expect(client.tuyaCloudRequest).toHaveBeenLastCalledWith('GET', '/api/v1/tuya/cloud/usage', undefined, 'tp-proxy-test');
      await fetch(`${baseUrl}/api/cores/c1/tuya/cloud/status`, {
        headers: { authorization: 'Bearer admin' },
      });
      expect(client.tuyaCloudRequest).toHaveBeenLastCalledWith('GET', '/api/v1/tuya/cloud/status', undefined, 'tp-proxy-test');
      const sync = await fetch(`${baseUrl}/api/cores/c1/tuya/cloud/sync`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer admin' },
        body: JSON.stringify({ force: true, refreshSpecifications: true }),
      });
      expect(sync.status).toBe(202);
      expect(client.tuyaCloudRequest).toHaveBeenLastCalledWith(
        'POST', '/api/v1/tuya/cloud/sync', { force: true, refreshSpecifications: true }, 'tp-proxy-test'
      );
      const refresh = await fetch(`${baseUrl}/api/cores/c1/tuya/cloud/refresh`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer admin' },
        body: JSON.stringify({ deviceId: canonical, force: true }),
      });
      expect(refresh.status).toBe(200);
      expect(client.tuyaCloudRequest).toHaveBeenLastCalledWith(
        'POST', `/api/v1/tuya/cloud/devices/${canonical}/refresh`, { force: true }, 'tp-proxy-test'
      );
      const verify = await fetch(`${baseUrl}/api/cores/c1/tuya/cloud/verify`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer admin' },
        body: JSON.stringify({ force: true }),
      });
      expect(verify.status).toBe(200);
      expect(client.tuyaCloudRequest).toHaveBeenLastCalledWith(
        'POST', '/api/v1/tuya/cloud/verify', { force: true }, 'tp-proxy-test'
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
