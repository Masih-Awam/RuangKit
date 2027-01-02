import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import {
  registerTuyaCloudRoutes,
  registerTuyaIrRoutes,
  type CoreRouteDeps,
} from '../../../src/features/core/coreRoutes.ts';
import type { TracedRequest } from '../../../src/app/http.ts';

function makeDeps(tuyaCloudRequest: ReturnType<typeof vi.fn>, tuyaIrRequest: ReturnType<typeof vi.fn>): CoreRouteDeps {
  return {
    auth: {
      authenticateBearer: async () => ({ id: 'u1', role: 'Administrator' }) as never,
    } as CoreRouteDeps['auth'],
    workspaceRepo: {
      getMemberRole: async () => 'owner',
    } as unknown as CoreRouteDeps['workspaceRepo'],
    coreRegistry: {
      getOwnerId: (coreId: string) => (coreId === 'core-1' || coreId === 'core-2' ? 'u1' : undefined),
      getClient: () => ({ tuyaCloudRequest, tuyaIrRequest }),
    } as unknown as CoreRouteDeps['coreRegistry'],
  } as unknown as CoreRouteDeps;
}

describe('coreRoutes Cloud IR & Local IR Copy', () => {
  const servers: Array<ReturnType<express.Express['listen']>> = [];
  afterEach(() => {
    while (servers.length > 0) servers.pop()?.close();
  });

  async function start(tuyaCloudRequest: ReturnType<typeof vi.fn>, tuyaIrRequest: ReturnType<typeof vi.fn>) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as TracedRequest).traceparent = '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01';
      next();
    });
    const deps = makeDeps(tuyaCloudRequest, tuyaIrRequest);
    registerTuyaCloudRoutes(app, deps);
    registerTuyaIrRoutes(app, deps);
    const server = app.listen(0, '127.0.0.1');
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  it('proxies Cloud IR cache read, refresh, and DELETE learn cancel', async () => {
    const tuyaCloudRequest = vi.fn(async () => ({ status: 200, data: { remotes: [] } }));
    const base = await start(tuyaCloudRequest, vi.fn());

    const res = await fetch(`${base}/api/cores/core-1/tuya/cloud/ir/remotes?deviceId=d_hub1`, {
      headers: { Authorization: 'Bearer admin' },
    });
    expect(res.status).toBe(200);
    expect(tuyaCloudRequest).toHaveBeenCalledWith(
      'GET',
      '/api/v1/tuya/cloud/ir/remotes?deviceId=d_hub1',
      undefined,
      expect.any(String)
    );

    await fetch(`${base}/api/cores/core-1/tuya/cloud/ir/operations/cirop_1`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer admin' },
    });
    expect(tuyaCloudRequest).toHaveBeenCalledWith(
      'DELETE',
      '/api/v1/tuya/cloud/ir/operations/cirop_1',
      undefined,
      expect.any(String)
    );

    await fetch(`${base}/api/cores/core-1/tuya/cloud/ir/operations/cirop_1/remediate`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin' },
    });
    expect(tuyaCloudRequest).toHaveBeenCalledWith(
      'POST',
      '/api/v1/tuya/cloud/ir/operations/cirop_1/remediate',
      {},
      expect.any(String)
    );
  });

  it('rejects cross-Core Local IR copy when target Core is not owned', async () => {
    const tuyaIrRequest = vi.fn();
    const base = await start(vi.fn(), tuyaIrRequest);
    const res = await fetch(`${base}/api/tuya/ir/copy`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceCoreId: 'core-1',
        targetCoreId: 'core-unauthorized',
        sourceDeviceId: 'd_1',
        targetDeviceId: 'd_2',
      }),
    });
    expect(res.status).toBe(404);
    expect(tuyaIrRequest).not.toHaveBeenCalled();
  });

  it('orchestrates cross-Core Local IR copy server-side via export -> import', async () => {
    const tuyaCloudRequest = vi.fn();
    const tuyaIrRequest = vi.fn(async (_method: string, path: string) => {
      if (path === '/api/v1/tuya/local/ir/export') {
        return { status: 200, data: { format: 'ruangkit-ir-library', schemaVersion: 1, remotes: [] } };
      }
      return { status: 200, data: { ok: true, createdRemotes: 1, createdCommands: 2, conflicts: [] } };
    });
    const base = await start(tuyaCloudRequest, tuyaIrRequest);

    const res = await fetch(`${base}/api/tuya/ir/copy`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceCoreId: 'core-1',
        targetCoreId: 'core-2',
        sourceDeviceId: 'd_1',
        targetDeviceId: 'd_2',
        mode: 'reject',
      }),
    });
    expect(res.status).toBe(200);
    expect(tuyaIrRequest).toHaveBeenCalledTimes(2);
    expect(tuyaCloudRequest).not.toHaveBeenCalled();
  });
});
