import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import net, { type AddressInfo } from 'node:net';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { AppError } from '../src/domain/errors.ts';
import { createTraceparent } from '@ruangkit/contracts';
import { GcsInstallerPublisher } from '../src/features/installer/GcsInstallerPublisher.ts';
import { CoreInstallerService } from '../src/features/installer/CoreInstallerService.ts';
import { PostgresDatabase } from '../src/infrastructure/PostgresDatabase.ts';
import { resolvePostgresConfig } from '../src/infrastructure/PostgresConfig.ts';
import { startServer } from '../src/server.ts';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();

async function allocateFreePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => resolve());
  });
  const address = probe.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  return address.port;
}

describe.skipIf(!TEST_DATABASE_URL)('server.ts', () => {
  const origEnv = { ...process.env };
  const cleanups: Array<() => Promise<void>> = [];

  async function resetTestDatabase() {
    if (!TEST_DATABASE_URL) return;
    const db = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
    try {
      await db.query(
        `DO $$ DECLARE r RECORD; BEGIN
           FOR r IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('users','sessions','refresh_tokens','workspaces','core_nodes','cloud_mqtt_config','core_logs','trace_errors','jwks_keys','dashboard_history_sources','activity_history','energy_history','sensor_history_hourly')) LOOP
             EXECUTE 'TRUNCATE TABLE ' || quote_ident(r.tablename) || ' CASCADE';
           END LOOP;
         END $$;`
      );
    } finally {
      await db.close();
    }
  }

  async function bootTestServer(nodeEnv: 'production' | 'development') {
    await resetTestDatabase();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-srv-'));
    const port = await allocateFreePort();
    process.env.NODE_ENV = nodeEnv;
    process.env.PORT = String(port);
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.RUANGKIT_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
    process.env.GCS_USE_ADC = 'false';
    if (nodeEnv === 'production') {
      process.env.PUBLIC_BASE_URL = 'https://ruangkit.test';
      process.env.ALLOWED_ORIGINS = 'https://ruangkit.test';
    }
    delete process.env.CLOUD_MQTT_URL;

    vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);

    if (nodeEnv === 'development') {
      vi.doMock('vite', () => ({
        createServer: vi.fn(async () => ({
          middlewares: (_req: unknown, _res: unknown, next: () => void) => next(),
        })),
      }));
    }

    const srv = await startServer();
    await new Promise<void>((resolve) => {
      if (srv.httpServer.listening) {
        resolve();
        return;
      }
      srv.httpServer.once('listening', () => resolve());
    });

    const actualPort = (srv.httpServer.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${actualPort}`;

    cleanups.push(async () => {
      srv.shutdown();
      await new Promise((r) => setTimeout(r, 80));
      await srv.db.close().catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
      exitSpy.mockRestore();
    });

    return { srv, baseUrl, exitSpy };
  }

  afterEach(async () => {
    for (const fn of cleanups.splice(0)) {
      await fn();
    }
    vi.restoreAllMocks();
    process.env = { ...origEnv };
  });

  it('serves production routes, auth, installer endpoints, trace lookup, core proxy, and error masking', async () => {
    vi.spyOn(GcsInstallerPublisher.prototype, 'hasServiceAccount').mockReturnValueOnce(true);
    vi.spyOn(GcsInstallerPublisher.prototype, 'publishAll').mockRejectedValueOnce(new Error('pub fail'));

    const { srv, baseUrl, exitSpy } = await bootTestServer('production');
    const gatewayCloseSpy = vi.spyOn(srv.webSocketGateway, 'close');
    const registryCloseSpy = vi.spyOn(srv.coreRegistry, 'closeAll');

    const securityHealth = await fetch(`${baseUrl}/api/health`);
    expect(securityHealth.status).toBe(200);
    expect(securityHealth.headers.get('x-powered-by')).toBeNull();
    expect(securityHealth.headers.get('x-content-type-options')).toBe('nosniff');
    expect(securityHealth.headers.get('x-frame-options')).toBeTruthy();
    expect(securityHealth.headers.get('strict-transport-security')).toContain('max-age=');
    expect(securityHealth.headers.get('referrer-policy')).toBeTruthy();
    expect(securityHealth.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(securityHealth.headers.get('cache-control')).toBe('no-store');

    // Trigger all bridged event listeners so every callback in server.ts is exercised
    const statusSpy = vi.spyOn(srv.workspaceUseCases, 'handleCloudMqttStatus').mockResolvedValue();
    const stateSpy = vi.spyOn(srv.workspaceUseCases, 'handleCloudCoreState').mockResolvedValue();
    const telSpy = vi.spyOn(srv.workspaceUseCases, 'handleCloudTelemetryBatch').mockResolvedValue();
    (srv.cloudMqttClient as unknown as { statusListeners: Set<(s: unknown) => void> }).statusListeners.forEach((fn) =>
      fn(srv.cloudMqttClient.getStatus())
    );
    (srv.cloudMqttClient as unknown as { stateListeners: Set<(k: string, e: unknown) => void> }).stateListeners.forEach(
      (fn) => fn('k1', { coreKey: 'k1', online: true })
    );
    (
      srv.cloudMqttClient as unknown as { telemetryListeners: Set<(k: string, b: unknown) => void> }
    ).telemetryListeners.forEach((fn) => fn('k1', { packets: [] }));
    expect(statusSpy).toHaveBeenCalled();
    expect(stateSpy).toHaveBeenCalled();
    expect(telSpy).toHaveBeenCalled();

    const reg = srv.coreRegistry as unknown as {
      statusListeners: Set<(id: string, s: unknown) => void>;
      logListeners: Set<(id: string, e: unknown) => void>;
      snapshotListeners: Set<(id: string, s: unknown) => void>;
      mqttPacketListeners: Set<(id: string, p: unknown) => void>;
      mqttStatusListeners: Set<(id: string) => void>;
      tuyaDataListeners: Set<(id: string, e: unknown) => void>;
      tuyaConnListeners: Set<(id: string, dev: string, on: boolean) => void>;
      zigbeeDataListeners: Set<(id: string, e: unknown) => void>;
    };
    vi.spyOn(srv.workspaceUseCases, 'handleCoreStatusUpdate').mockResolvedValue();
    vi.spyOn(srv.workspaceUseCases, 'handleCoreLog').mockResolvedValue();
    vi.spyOn(srv.workspaceUseCases, 'handleCoreSnapshot').mockResolvedValue();
    vi.spyOn(srv.workspaceUseCases, 'handleIncomingMqttPacket').mockResolvedValue();
    vi.spyOn(srv.workspaceUseCases, 'handleMqttStatusUpdate').mockResolvedValue();
    vi.spyOn(srv.workspaceUseCases, 'handleTuyaLocalData').mockResolvedValue();
    vi.spyOn(srv.workspaceUseCases, 'handleTuyaLocalConnectionChange').mockResolvedValue();
    vi.spyOn(srv.workspaceUseCases, 'handleCoreZigbeeData').mockResolvedValue();

    reg.statusListeners.forEach((fn) => fn('c1', {}));
    reg.logListeners.forEach((fn) => fn('c1', {}));
    reg.snapshotListeners.forEach((fn) => fn('c1', {}));
    reg.mqttPacketListeners.forEach((fn) => fn('c1', {}));
    reg.mqttStatusListeners.forEach((fn) => fn('c1'));
    reg.tuyaDataListeners.forEach((fn) => fn('c1', {}));
    reg.tuyaConnListeners.forEach((fn) => fn('c1', 'd1', true));
    reg.zigbeeDataListeners.forEach((fn) => fn('c1', {}));

    // JWKS, OpenAPI, Health
    const tp = createTraceparent();
    const jwks1 = await fetch(`${baseUrl}/.well-known/jwks.json`, { headers: { traceparent: tp } });
    expect(jwks1.status).toBe(200);
    expect(jwks1.headers.get('traceparent')).toBe(tp);
    const jwks2 = await fetch(`${baseUrl}/api/auth/jwks.json`);
    expect(jwks2.status).toBe(200);
    const openapi = await fetch(`${baseUrl}/api/openapi.json`);
    expect(openapi.status).toBe(200);

    vi.spyOn(srv.coreRegistry, 'listNodes').mockReturnValueOnce([
      {
        id: 'c1',
        name: 'C1',
        coreKey: 'k1',
        transportMode: 'http',
        status: 'connected',
        urlSet: true,
        tokenSet: true,
        mqttStatus: { status: 'connected', brokerUrl: '', protocolVersion: 5, messageCount: 0, topicsSeen: [] },
        tuyaStatus: { cloudStatus: 'connected', region: 'sg', pulsarStatus: 'connected', clientIdSet: true, localDevicesOnline: 1, discoveredLan: [] },
        zigbeeOnline: true,
        zigbeePermitJoinSeconds: 0,
        deviceCount: 0,
      },
    ]);
    const health = await fetch(`${baseUrl}/api/health`);
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as Record<string, unknown>;
    expect(healthJson).toEqual({ status: 'ok', timestamp: expect.any(String) });

    // Installer endpoints
    const manifest = await fetch(`${baseUrl}/api/installer/core/manifest`);
    expect(manifest.status).toBe(200);

    const sh1 = await fetch(`${baseUrl}/api/installer/core/install.sh`);
    expect(sh1.status).toBe(200);
    const poisonedInstaller = await fetch(`${baseUrl}/api/installer/core/install.sh`, { headers: { 'x-forwarded-host': 'evil.example' } });
    expect(poisonedInstaller.status).toBe(200);
    expect(await poisonedInstaller.text()).not.toContain('evil.example');
    const sh2 = await fetch(`${baseUrl}/api/installer/core/install.sh?download=1`);
    expect(sh2.headers.get('content-disposition')).toContain('install-ruangkit-core.sh');
    vi.spyOn(CoreInstallerService.prototype, 'renderInstallScript').mockImplementationOnce(() => {
      throw new Error('sh fail');
    });
    expect((await fetch(`${baseUrl}/api/installer/core/install.sh`)).status).toBe(500);

    const ps1 = await fetch(`${baseUrl}/api/installer/core/install.ps1`);
    expect(ps1.status).toBe(200);
    const ps2 = await fetch(`${baseUrl}/api/installer/core/install.ps1?download=1`);
    expect(ps2.headers.get('content-disposition')).toContain('install-ruangkit-core.ps1');
    vi.spyOn(CoreInstallerService.prototype, 'renderInstallScript').mockImplementationOnce(() => {
      throw new Error('ps1 fail');
    });
    expect((await fetch(`${baseUrl}/api/installer/core/install.ps1`)).status).toBe(500);

    const bundleTgz = await fetch(`${baseUrl}/api/installer/core/bundle`);
    expect(bundleTgz.status).toBe(200);
    const bundleZip = await fetch(`${baseUrl}/api/installer/core/bundle?format=zip`);
    expect(bundleZip.status).toBe(200);
    vi.spyOn(CoreInstallerService.prototype, 'buildCoreBundleAsync').mockImplementationOnce(async () => {
      throw new Error('bundle fail');
    });
    expect((await fetch(`${baseUrl}/api/installer/core/bundle`)).status).toBe(500);

    expect((await fetch(`${baseUrl}/api/installer/core/binary/missing`)).status).toBe(404);
    const dummyBin = path.join(os.tmpdir(), `rk-bin-${Date.now()}`);
    fs.writeFileSync(dummyBin, 'bin');
    vi.spyOn(CoreInstallerService.prototype, 'resolveBinaryAsset').mockReturnValueOnce(dummyBin);
    expect((await fetch(`${baseUrl}/api/installer/core/binary/ruangkit-core-linux-amd64`)).status).toBe(200);
    fs.rmSync(dummyBin, { force: true });

    expect((await fetch(`${baseUrl}/api/installer/core/package/missing`)).status).toBe(404);
    const dummyPkg = path.join(os.tmpdir(), `rk-pkg-${Date.now()}`);
    fs.writeFileSync(dummyPkg, 'pkg');
    vi.spyOn(CoreInstallerService.prototype, 'buildClickablePackage').mockReturnValueOnce({
      kind: 'file',
      filePath: dummyPkg,
      filename: 'p.exe',
      contentType: 'application/octet-stream',
    });
    expect((await fetch(`${baseUrl}/api/installer/core/package/windows-amd64-exe`)).status).toBe(200);
    fs.rmSync(dummyPkg, { force: true });

    vi.spyOn(CoreInstallerService.prototype, 'buildClickablePackageAsync').mockResolvedValueOnce({
      kind: 'buffer',
      buffer: Buffer.from('zip'),
      filename: 'p.zip',
      contentType: 'application/zip',
    });
    expect((await fetch(`${baseUrl}/api/installer/core/package/macos-arm64-app`)).status).toBe(200);

    vi.spyOn(CoreInstallerService.prototype, 'buildClickablePackage').mockImplementationOnce(() => {
      throw new Error('pkg err');
    });
    expect((await fetch(`${baseUrl}/api/installer/core/package/windows-amd64-exe`)).status).toBe(500);

    // 415 Unsupported Media Type & 400 Malformed JSON
    const r415 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{}',
    });
    expect(r415.status).toBe(415);

    const r415NoHeader = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
    });
    expect(r415NoHeader.status).toBe(415);

    const r400 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad',
    });
    expect(r400.status).toBe(400);

    const r413 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pad: 'a'.repeat(600_000) }),
    });
    expect(r413.status).toBe(413);
    expect(r413.headers.get('content-type')).toContain('application/problem+json');
    expect(r413.headers.get('cache-control')).toBe('no-store');
    await expect(r413.json()).resolves.toMatchObject({ status: 413, title: 'Payload Too Large' });

    // Auth endpoints
    expect(
      (
        await fetch(`${baseUrl}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '[]',
        })
      ).status
    ).toBe(422);

    expect(
      (
        await fetch(`${baseUrl}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 1, email: 2, password: 3 }),
        })
      ).status
    ).toBe(422);

    const regOk = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Alice', email: 'alice@ruangkit.io', password: 'password1234' }),
    });
    expect(regOk.status).toBe(201);
    const registration = (await regOk.json()) as { token: string; user: { id: string; role: string } };
    const { token } = registration;
    expect(registration.user.role).toBe('Member');
    const registrationCookie = regOk.headers.get('set-cookie');
    expect(registrationCookie).toContain('HttpOnly');
    expect(registrationCookie).toContain('SameSite=Lax');
    expect(registrationCookie).toContain('Path=/api/auth');
    const cookiePair = registrationCookie!.split(';', 1)[0];
    const crossOriginRefresh = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST', headers: { Cookie: cookiePair, Origin: 'https://attacker.example' },
    });
    expect(crossOriginRefresh.status).toBe(403);
    const refreshedResponse = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST', headers: { Cookie: cookiePair },
    });
    expect(refreshedResponse.status).toBe(200);
    expect(refreshedResponse.headers.get('set-cookie')).toContain('HttpOnly');
    const refreshed = await refreshedResponse.json() as { token: string; expiresIn: number };
    expect(refreshed.token).not.toBe(token);
    expect(refreshed.expiresIn).toBe(15 * 60);
    expect((await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${refreshed.token}` } })).status).toBe(200);

    expect(
      (
        await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '[]',
        })
      ).status
    ).toBe(422);
    expect(
      (
        await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 1, password: 2 }),
        })
      ).status
    ).toBe(422);
    expect(
      (
        await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'alice@ruangkit.io', password: 'password1234' }),
        })
      ).status
    ).toBe(200);

    expect((await fetch(`${baseUrl}/api/auth/me`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);

    // Public registration never grants admin access.
    expect((await fetch(`${baseUrl}/api/admin/traces/abc`)).status).toBe(401);
    expect(
      (await fetch(`${baseUrl}/api/admin/traces/missing`, { headers: { Authorization: `Bearer ${token}` } })).status
    ).toBe(403);

    const recordedTrace = srv.traceLogger.record({
      status: 500,
      traceparent: createTraceparent(),
      source: 'http',
      location: 'GET /x',
      error: new Error('boom'),
    });
    expect(
      (
        await fetch(`${baseUrl}/api/admin/traces/${recordedTrace.traceId}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status
    ).toBe(403);

    const memberRes = await srv.db.query<{ id: string }>("SELECT id FROM users WHERE email = 'alice@ruangkit.io'");
    const memberRow = memberRes.rows[0]!;
    await srv.db.query("UPDATE users SET role = 'Administrator' WHERE id = $1", [memberRow.id]);
    await srv.db.query(
      `INSERT INTO core_nodes (id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at)
       VALUES ('c1', $1, 'Core One', 'https://core.example.com', 'tok', 'core_one', 'http', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
      [memberRow.id]
    );
    expect(
      (await fetch(`${baseUrl}/api/admin/traces/${recordedTrace.traceId}`, {
        headers: { Authorization: `Bearer ${token}` },
      })).status
    ).toBe(200);

    // Non-admin cannot inspect or control Core infrastructure.
    await srv.db.query("UPDATE users SET role = 'Member' WHERE id = $1", [memberRow.id]);
    expect(
      (
        await fetch(`${baseUrl}/api/admin/traces/${recordedTrace.traceId}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status
    ).toBe(403);

    // Core DB & Console endpoints
    expect((await fetch(`${baseUrl}/api/cores/c1/db`)).status).toBe(401);
    expect(
      (await fetch(`${baseUrl}/api/cores/missing/db`, { headers: { Authorization: `Bearer ${token}` } })).status
    ).toBe(403);

    await srv.db.query("UPDATE users SET role = 'Administrator' WHERE id = $1", [memberRow.id]);

    const otherRegistration = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Bob', email: 'bob@ruangkit.io', password: 'password1234' }),
    });
    const otherAuth = (await otherRegistration.json()) as { token: string; user: { id: string } };
    await srv.db.query("UPDATE users SET role = 'Administrator' WHERE id = $1", [otherAuth.user.id]);
    expect(
      (await fetch(`${baseUrl}/api/cores/c1/db`, {
        headers: { Authorization: `Bearer ${otherAuth.token}` },
      })).status
    ).toBe(404);

    const mockCoreClient = {
      inspectDatabase: vi.fn(async () => ({ table: 'core_logs', rows: [] })),
      runConsoleCommand: vi.fn(async () => ({ ok: true, output: 'pong' })),
      sendDeviceCommand: vi.fn(async () => ({ status: 'accepted', requestId: 'devcmd_mock' })),
      refreshTuyaCloudDevice: vi.fn(async () => ({ ok: true })),
      verifyTuyaCloud: vi.fn(async () => ({ ok: true })),
      tuyaCloudRequest: vi.fn(async () => ({ status: 200, data: {} })),
      tuyaIrRequest: vi.fn(async (method: string, path: string, body: unknown) => ({
        status: method === 'POST' && (path.endsWith('/learn') || path.endsWith('/send')) ? 202 : 200,
        data: { method, path, body },
      })),
    };
    vi.spyOn(srv.coreRegistry, 'getClient').mockReturnValue(mockCoreClient as never);
    vi.spyOn(srv.coreRegistry, 'getOwnerId').mockImplementation((coreId) => (coreId === 'c1' ? memberRow.id : undefined));
    expect((await fetch(`${baseUrl}/api/cores/c1/db?table=users&limit=10`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
    mockCoreClient.inspectDatabase.mockRejectedValueOnce(new AppError(400, 'Bad', 'bad table', 'bad-table'));
    expect(
      (await fetch(`${baseUrl}/api/cores/c1/db`, { headers: { Authorization: `Bearer ${token}` } })).status
    ).toBe(400);
    mockCoreClient.inspectDatabase.mockRejectedValueOnce(new AppError(503, 'Down', 'core down', 'down'));
    expect(
      (await fetch(`${baseUrl}/api/cores/c1/db`, { headers: { Authorization: `Bearer ${token}` } })).status
    ).toBe(503);

    // Tuya Local IR proxy: authenticated owner routes forward exact Core paths/bodies.
    expect(
      (await fetch(`${baseUrl}/api/cores/c1/tuya/ir/remotes?deviceId=dev%201`)).status
    ).toBe(401);
    const remotesRes = await fetch(`${baseUrl}/api/cores/c1/tuya/ir/remotes?deviceId=dev%201`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(remotesRes.status).toBe(200);
    expect(mockCoreClient.tuyaIrRequest).toHaveBeenLastCalledWith(
      'GET',
      '/api/v1/tuya/local/ir/remotes?deviceId=dev%201',
      undefined,
      expect.any(String)
    );
    const learnRes = await fetch(`${baseUrl}/api/cores/c1/tuya/ir/learn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ deviceId: 'dev-1', remote: 'AC', command: 'Power' }),
    });
    expect(learnRes.status).toBe(202);
    expect(mockCoreClient.tuyaIrRequest).toHaveBeenLastCalledWith(
      'POST',
      '/api/v1/tuya/local/ir/learn',
      { deviceId: 'dev-1', remote: 'AC', command: 'Power' },
      expect.any(String)
    );
    const sendRes = await fetch(`${baseUrl}/api/cores/c1/tuya/ir/codes/c%2F1/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ value: 'press', requestId: 'req-1' }),
    });
    expect(sendRes.status).toBe(202);
    expect(mockCoreClient.tuyaIrRequest).toHaveBeenLastCalledWith(
      'POST',
      '/api/v1/tuya/local/ir/codes/c%2F1/send',
      { value: 'press', requestId: 'req-1' },
      expect.any(String)
    );
    const commandRes = await fetch(`${baseUrl}/api/cores/c1/tuya/ir/commands/cmd%2F1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(commandRes.status).toBe(200);
    expect(mockCoreClient.tuyaIrRequest).toHaveBeenLastCalledWith(
      'GET',
      '/api/v1/commands/cmd%2F1',
      undefined,
      expect.any(String)
    );
    const remediateRes = await fetch(`${baseUrl}/api/cores/c1/tuya/ir/operations/op-1/remediate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    });
    expect(remediateRes.status).toBe(200);
    expect(mockCoreClient.tuyaIrRequest).toHaveBeenLastCalledWith(
      'POST',
      '/api/v1/tuya/local/ir/operations/op-1/remediate',
      {},
      expect.any(String)
    );
    mockCoreClient.tuyaIrRequest.mockRejectedValueOnce(new AppError(409, 'Busy', 'TUYA_IR_SESSION_BUSY', 'core-tuya-ir-session-busy', undefined, { errorCode: 'TUYA_IR_SESSION_BUSY', stage: 'arbiter', retryable: true }));
    const busyRes = await fetch(`${baseUrl}/api/cores/c1/tuya/ir/learn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ deviceId: 'dev-1', remote: 'AC', command: 'Power' }),
    });
    expect(busyRes.status).toBe(409);
    const busyBody = await busyRes.json() as Record<string, unknown>;
    expect(busyBody.errorCode).toBe('TUYA_IR_SESSION_BUSY');
    expect(busyBody.stage).toBe('arbiter');
    expect(busyBody.retryable).toBe(true);

    expect(
      (
        await fetch(`${baseUrl}/api/cores/c1/console`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command: 'ping' }),
        })
      ).status
    ).toBe(401);
    expect(
      (
        await fetch(`${baseUrl}/api/cores/missing/console`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ command: 'ping' }),
        })
      ).status
    ).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/api/cores/c1/console`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ command: '  ' }),
        })
      ).status
    ).toBe(422);
    expect(
      (
        await fetch(`${baseUrl}/api/cores/c1/console`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ command: 123 }),
        })
      ).status
    ).toBe(422);
    expect(
      (
        await fetch(`${baseUrl}/api/cores/c1/console`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ command: 'ping' }),
        })
      ).status
    ).toBe(200);
    mockCoreClient.runConsoleCommand.mockRejectedValueOnce(new Error('exec error'));
    expect(
      (
        await fetch(`${baseUrl}/api/cores/c1/console`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ command: 'ping' }),
        })
      ).status
    ).toBe(500);

    // Logout with non-empty body and invalid content-type triggers 415
    expect(
      (
        await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${token}` },
          body: 'x',
        })
      ).status
    ).toBe(415);

    // Logout with empty body (exempt from 415)
    expect(
      (
        await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status
    ).toBe(200);

    // Logout with Transfer-Encoding: chunked (omits Content-Length header)
    const chunkedLogoutStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        `${baseUrl}/api/auth/logout`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Transfer-Encoding': 'chunked' },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on('error', reject);
      req.end();
    });
    expect(chunkedLogoutStatus).toBe(200);

    // Static fallback in production (404 when dist/index.html doesn't exist is still executed)
    await fetch(`${baseUrl}/some-spa-route`);

    srv.shutdown();
    await new Promise((r) => setTimeout(r, 40));
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(gatewayCloseSpy).toHaveBeenCalledTimes(1);
    expect(registryCloseSpy).toHaveBeenCalledTimes(1);
  });

  it('rate limits repeated authentication attempts by IP and account', async () => {
    const { baseUrl } = await bootTestServer('production');
    let lastStatus = 0;
    for (let i = 0; i < 11; i += 1) {
      const response = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'rate-test@example.com', password: 'wrong-password' }),
      });
      lastStatus = response.status;
    }
    expect(lastStatus).toBe(429);
  }, 45_000);

  it('rate limits public installer bundle downloads', async () => {
    const { baseUrl } = await bootTestServer('production');
    let lastStatus = 0;
    for (let i = 0; i < 21; i += 1) lastStatus = (await fetch(`${baseUrl}/api/installer/core/bundle`)).status;
    expect(lastStatus).toBe(429);
  });

  it('persists and recovers PostgreSQL data across server restarts', async () => {
    await resetTestDatabase();
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    vi.spyOn(console, 'log').mockImplementation(() => {});

    process.env.NODE_ENV = 'production';
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.RUANGKIT_SECRET_KEY = Buffer.alloc(32, 9).toString('base64');
    process.env.PUBLIC_BASE_URL = 'https://ruangkit.test';
    process.env.ALLOWED_ORIGINS = 'https://ruangkit.test';
    process.env.GCS_USE_ADC = 'false';
    delete process.env.CLOUD_MQTT_URL;

    const waitListening = (server: http.Server) =>
      new Promise<void>((resolve, reject) => {
        if (server.listening) return resolve();
        server.once('listening', () => resolve());
        server.once('error', reject);
      });
    let srv: Awaited<ReturnType<typeof startServer>> | undefined;
    try {
      process.env.PORT = String(await allocateFreePort());
      srv = await startServer();
      await waitListening(srv.httpServer);
      const firstBase = `http://127.0.0.1:${(srv.httpServer.address() as AddressInfo).port}`;
      const registration = await fetch(`${firstBase}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Local User', email: 'local@ruangkit.test', password: 'local-password-123' }),
      });
      expect(registration.status).toBe(201);
      srv.shutdown();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await srv.db.close().catch(() => {});
      srv = undefined;

      process.env.PORT = String(await allocateFreePort());
      srv = await startServer();
      await waitListening(srv.httpServer);
      const secondBase = `http://127.0.0.1:${(srv.httpServer.address() as AddressInfo).port}`;
      const login = await fetch(`${secondBase}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'local@ruangkit.test', password: 'local-password-123' }),
      });
      expect(login.status).toBe(200);
      const loginBody = (await login.json()) as { user: { email: string }; state: { profile: { email: string } } };
      expect(loginBody.user.email).toBe('local@ruangkit.test');
      expect(loginBody.state.profile.email).toBe('local@ruangkit.test');
      srv.shutdown();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await srv.db.close().catch(() => {});
      expect(exitSpy).toHaveBeenCalled();
      srv = undefined;
    } finally {
      if (srv) {
        try {
          srv.shutdown();
          await new Promise((resolve) => setTimeout(resolve, 80));
        } catch {
          // ignore cleanup shutdown failure
        }
        await srv.db.close().catch(() => {});
      }
      exitSpy.mockRestore();
    }
  }, 25_000);

  it('mounts Vite middleware in development mode', async () => {
    const { baseUrl } = await bootTestServer('development');
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
  });

  it('auto-starts when imported outside Vitest environment', async () => {
    await resetTestDatabase();
    const origVitest = process.env.VITEST;
    const origPublicBaseUrl = process.env.PUBLIC_BASE_URL;
    const origAllowedOrigins = process.env.ALLOWED_ORIGINS;
    const origSecretKey = process.env.RUANGKIT_SECRET_KEY;
    const origGcsUseAdc = process.env.GCS_USE_ADC;
    const origDatabaseUrl = process.env.DATABASE_URL;
    process.env.NODE_ENV = 'production';
    process.env.PUBLIC_BASE_URL = 'https://ruangkit.test';
    process.env.ALLOWED_ORIGINS = 'https://ruangkit.test';
    process.env.RUANGKIT_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
    process.env.GCS_USE_ADC = 'false';
    process.env.PORT = String(await allocateFreePort());
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    delete process.env.CLOUD_MQTT_URL;

    vi.spyOn(console, 'log').mockImplementation(() => {});

    let autoServer: http.Server | undefined;
    const origCreateServer = http.createServer;
    const createServerSpy = vi.spyOn(http, 'createServer').mockImplementation(((...args: unknown[]) => {
      const s = (origCreateServer as (...a: unknown[]) => http.Server)(...args);
      autoServer = s;
      return s;
    }) as typeof http.createServer);

    vi.resetModules();
    delete process.env.VITEST;
    try {
      await import('../src/server.ts');
      await new Promise<void>((resolve) => {
        const check = () => {
          if (autoServer?.listening) {
            resolve();
            return;
          }
          setTimeout(check, 15);
        };
        check();
      });
      expect(autoServer?.listening).toBe(true);
    } finally {
      const restore = (k: string, v: string | undefined) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
      restore('VITEST', origVitest);
      restore('PUBLIC_BASE_URL', origPublicBaseUrl);
      restore('ALLOWED_ORIGINS', origAllowedOrigins);
      restore('SECRET_KEY', origSecretKey);
      restore('RUANGKIT_SECRET_KEY', origSecretKey);
      restore('GCS_USE_ADC', origGcsUseAdc);
      restore('DATABASE_URL', origDatabaseUrl);
      createServerSpy.mockRestore();
      autoServer?.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        if (!autoServer) return resolve();
        autoServer.close(() => resolve());
      });
    }
  });
});
