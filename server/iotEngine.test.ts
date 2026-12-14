import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  createProblem,
  createTraceparent,
  extractTraceId,
  isValidTraceparent,
  nowIso,
  WS_CLIENT_ACTIONS,
} from '../src/domain/standards.ts';
import { AuthUseCases } from './application/AuthUseCases.ts';
import { WorkspaceUseCases } from './application/WorkspaceUseCases.ts';
import { AppError, badGatewayError } from './domain/errors.ts';
import { ingestMqttPacketIntoState } from './domain/telemetryMappers.ts';
import {
  applyCoreSnapshotToState,
  applyTuyaCloudEventToState,
  applyTuyaLocalDataToState,
  upsertTuyaCloudDevices,
} from './domain/tuyaMapper.ts';
import { createInitialAppState } from './domain/workspaceFactory.ts';
import {
  buildCloudMqttSubscriptions,
} from './infrastructure/CloudMqttClient.ts';
import {
  CoreInstallerService,
  sanitizeOrigin,
  sanitizePublicMqttUrl,
} from './infrastructure/CoreInstallerService.ts';
import {
  validateBrokerUrl,
  validateCoreUrl,
  validateTuyaLocalIp,
} from './infrastructure/envConfig.ts';
import {
  buildCloudOpenApiSpec,
  CLOUD_MQTT_CORE_RPC_ACTIONS,
  CLOUD_REST_ENDPOINTS,
} from './infrastructure/openApiSpec.ts';
import { JwksService } from './infrastructure/JwksService.ts';
import {
  SqliteCloudMqttRepository,
  SqliteCoreRepository,
  SqliteSessionRepository,
  SqliteUserRepository,
  SqliteWorkspaceRepository,
} from './infrastructure/repositories.ts';
import type {
  CloudCommandAckEnvelope,
  CloudCoreStateEnvelope,
  CloudMqttConnectConfig,
  CloudTelemetryBatchEnvelope,
  ICloudMqttBridge,
  StoredCloudMqttConfig,
} from './domain/ports.ts';
import type { CloudMqttBrokerState } from '../src/types/iot.ts';
import { RuangKitCoreClient } from './infrastructure/RuangKitCoreClient.ts';
import { RuangKitCoreRegistry } from './infrastructure/RuangKitCoreRegistry.ts';
import { openSqliteDatabase } from './infrastructure/SqliteDatabase.ts';
import { TraceErrorLogger } from './infrastructure/TraceErrorLogger.ts';

interface RecordedCoreCall {
  path: string;
  body?: Record<string, unknown>;
  tp: string;
}

async function startMockCoreServer(opts: {
  token: string;
  zigbeeIeee: string;
  zigbeeName: string;
  tuyaId: string;
  coreKey?: string;
  failPublish?: boolean;
}) {
  const calls: RecordedCoreCall[] = [];

  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${opts.token}`) {
      res.writeHead(401, { 'Content-Type': 'application/problem+json' });
      res.end(JSON.stringify({ title: 'Unauthorized', status: 401, detail: 'Bad token' }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const parsedBody = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : undefined;
      const urlPath = (req.url || '/').split('?')[0];
      calls.push({
        path: urlPath,
        body: parsedBody,
        tp: String(req.headers.traceparent || ''),
      });

      if (urlPath === '/api/v1/mqtt/publish' && opts.failPublish) {
        res.writeHead(500, { 'Content-Type': 'application/problem+json' });
        res.end(
          JSON.stringify({
            title: 'Internal Error',
            status: 500,
            detail: 'SECRET_INTERNAL_STACK_ON_LOCAL_CORE_DISK_PATH',
          })
        );
        return;
      }

      res.setHeader('Content-Type', 'application/json');
      if (urlPath === '/api/v1/state') {
        res.end(
          JSON.stringify({
            version: '1.0.0',
            ...(opts.coreKey ? { coreKey: opts.coreKey } : {}),
            uptimeSec: 42,
            mqttStatus: {
              status: 'connected',
              brokerUrl: 'mqtts://broker.devoutsys.com:8883',
              protocolVersion: 5,
              messageCount: 1,
              topicsSeen: ['gateway-01/plc-control/data'],
            },
            tuyaCloudStatus: {
              cloudStatus: 'connected',
              region: 'sg',
              pulsarStatus: 'connected',
              clientIdSet: true,
              lastSyncIso: nowIso(),
            },
            tuyaCloudDevices: [],
            tuyaLocalOnline: 0,
            discoveredLan: [{ id: opts.tuyaId, ip: '192.168.1.77', version: '3.3' }],
            tuyaDevices: [],
            zigbeeOnline: true,
            zigbeePermitJoinSeconds: 0,
            zigbeeDevices: [
              {
                ieeeAddress: opts.zigbeeIeee,
                friendlyName: opts.zigbeeName,
                online: true,
                metrics: { state: 'OFF', linkquality: 180 },
                receivedAtIso: nowIso(),
              },
            ],
            logs: [
              {
                id: `boot-${opts.zigbeeIeee}`,
                timestamp: nowIso(),
                level: 'info',
                module: 'system',
                message: 'RuangKitCore ready',
                traceparent: createTraceparent(),
              },
            ],
          })
        );
        return;
      }

      if (urlPath === '/api/v1/tuya/cloud/configure' || urlPath === '/api/v1/tuya/cloud/sync') {
        res.end(
          JSON.stringify({
            tuyaCloudStatus: {
              cloudStatus: 'connected',
              region: String(parsedBody?.region || 'sg'),
              pulsarStatus: 'connected',
              clientIdSet: true,
              lastSyncIso: nowIso(),
            },
            devices: [
              {
                id: opts.tuyaId,
                name: `Plug ${opts.tuyaId.slice(-3)}`,
                category: 'cz',
                online: true,
                ip: '192.168.1.77',
                hasLocalKey: true,
                status: [
                  { code: 'switch_1', value: false },
                  { code: 'cur_power', value: 452 },
                ],
              },
            ],
          })
        );
        return;
      }

      if (urlPath === '/api/v1/tuya/connect') {
        res.end(JSON.stringify({ dps: { '1': false, '19': 250 } }));
        return;
      }

      if (urlPath === '/api/v1/admin/db') {
        res.end(
          JSON.stringify({
            dbPath: '/app/data/ruangkit-core.db',
            sizeBytes: 12288,
            tables: [{ name: 'core_logs', rowCount: 1 }],
            activeTable: 'core_logs',
            rows: [{ id: 'boot', level: 'info', module: 'system', message: 'ready' }],
          })
        );
        return;
      }

      if (urlPath === '/api/v1/admin/console') {
        res.end(
          JSON.stringify({
            command: String(parsedBody?.command || ''),
            output: 'RuangKitCore v1.1.0 | ok',
            exitCode: 0,
            timestamp: nowIso(),
            traceId: '12345678',
          })
        );
        return;
      }

      if (urlPath === '/api/v1/cloud-mqtt/configure') {
        res.end(
          JSON.stringify({
            cloudMqttStatus: {
              status: 'connected',
              brokerUrl: String(parsedBody?.brokerUrl || ''),
              coreKey: String(parsedBody?.coreKey || 'villa-core'),
              usernameSet: Boolean(parsedBody?.username),
              coalesceMs: Number(parsedBody?.coalesceMs || 120),
              bridgedCount: 0,
              droppedCount: 0,
              commandsCount: 0,
            },
          })
        );
        return;
      }

      if (
        urlPath === '/api/v1/mqtt/publish' ||
        urlPath === '/api/v1/tuya/cloud/command' ||
        urlPath === '/api/v1/tuya/dps' ||
        urlPath === '/api/v1/zigbee/permit-join' ||
        urlPath === '/api/v1/zigbee/command'
      ) {
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      res.writeHead(404);
      res.end('{}');
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  return {
    url: `http://127.0.0.1:${address.port}`,
    calls,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test('W3C Trace Context, ISO 8601, and RFC 9457 ProblemDetail conform to standards and mask 5xx', () => {
  const tp = createTraceparent();
  assert.equal(isValidTraceparent(tp), true);
  assert.match(nowIso(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

  const prob400 = createProblem(400, 'Bad Payload', 'Invalid JSON', 'bad-json', '/ws', tp);
  assert.equal(prob400.status, 400);
  assert.equal(prob400.detail, 'Invalid JSON');
  assert.equal(prob400.type, 'https://ruangkit.io/problems/bad-json');
  assert.equal(prob400.traceId, extractTraceId(tp));

  const prob502 = createProblem(
    502,
    'Bad Gateway',
    'SENSITIVE_STACK_TRACE_LEAK',
    'upstream-core-error',
    '/ws',
    tp
  );
  assert.equal(prob502.status, 502);
  assert.equal(prob502.detail.includes('SENSITIVE_STACK_TRACE_LEAK'), false);
  assert.equal(prob502.traceId, extractTraceId(tp));
});

test('SQLite TraceErrorLogger persists original 5xx errors across restarts for W3C traceId lookup', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-trace-'));
  const dbFile = path.join(tmpDir, 'trace.db');
  const db1 = openSqliteDatabase(dbFile);
  const logger1 = new TraceErrorLogger(db1);
  const tp = createTraceparent();
  const err = badGatewayError('Upstream Core failed with DB password mismatch');

  const origConsoleError = console.error;
  console.error = () => {};
  try {
    const rec = logger1.record({
      status: err.status,
      traceparent: tp,
      source: 'ws',
      location: '/ws#mqtt:publish',
      error: err,
    });
    db1.close();

    const db2 = openSqliteDatabase(dbFile);
    const logger2 = new TraceErrorLogger(db2);
    const found = logger2.getByTraceId(rec.traceId);
    assert.ok(found);
    assert.equal(found.traceparent, tp);
    assert.equal(found.originalMessage.includes('Upstream Core failed'), true);
    assert.equal(found.location, '/ws#mqtt:publish');
    db2.close();
  } finally {
    console.error = origConsoleError;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AuthUseCases persists users, issues ES256 JWKS JWTs, revokes on logout, and enforces RFC 422/409/401', () => {
  const db = openSqliteDatabase(':memory:');
  try {
    const jwks = new JwksService();
    const otherJwks = new JwksService();
    const auth = new AuthUseCases(
      new SqliteUserRepository(db),
      new SqliteSessionRepository(db),
      jwks
    );

    const jwksDoc = auth.getJwks();
    assert.equal(jwksDoc.keys.length, 1);
    assert.equal(jwksDoc.keys[0].kty, 'EC');
    assert.equal(jwksDoc.keys[0].crv, 'P-256');
    assert.equal(jwksDoc.keys[0].alg, 'ES256');
    assert.equal(jwksDoc.keys[0].use, 'sig');
    assert.equal('d' in (jwksDoc.keys[0] as unknown as Record<string, unknown>), false);

    const invalid = auth.register({ name: 'A', email: 'bad-email', password: '123' });
    assert.equal(invalid.ok, false);
    if (!invalid.ok) {
      assert.equal(invalid.status, 422);
      assert.ok(invalid.fieldErrors?.name);
      assert.ok(invalid.fieldErrors?.email);
      assert.ok(invalid.fieldErrors?.password);
    }

    const reg = auth.register({ name: 'Faris', email: 'faris@ruangkit.io', password: 'secret123' });
    assert.equal(reg.ok, true);
    if (!reg.ok) return;

    assert.equal(reg.tokenType, 'Bearer');
    assert.equal(reg.jwksUri, '/.well-known/jwks.json');
    const jwtParts = reg.token.split('.');
    assert.equal(jwtParts.length, 3);
    const jwtHeader = JSON.parse(Buffer.from(jwtParts[0], 'base64url').toString('utf8')) as {
      alg: string;
      typ: string;
      kid: string;
    };
    assert.equal(jwtHeader.alg, 'ES256');
    assert.equal(jwtHeader.typ, 'JWT');
    assert.equal(jwtHeader.kid, jwksDoc.keys[0].kid);

    const tamperedPayload = Buffer.from(
      JSON.stringify({ sub: reg.user.id, email: 'attacker@evil.test', iss: 'ruangkit-cloud', aud: 'ruangkit-api', exp: 9999999999 })
    ).toString('base64url');
    assert.equal(auth.authenticateBearer(`${jwtParts[0]}.${tamperedPayload}.${jwtParts[2]}`), null);

    const algNoneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    assert.equal(auth.authenticateBearer(`${algNoneHeader}.${jwtParts[1]}.`), null);
    assert.equal(otherJwks.verifyJwt(reg.token), null);

    const dup = auth.register({ name: 'Faris 2', email: 'faris@ruangkit.io', password: 'secret123' });
    assert.equal(dup.ok, false);
    if (!dup.ok) {
      assert.equal(dup.status, 409);
      assert.ok(dup.fieldErrors?.email);
    }

    assert.equal(auth.authenticateBearer(reg.token)?.email, 'faris@ruangkit.io');
    const bad = auth.login({ email: 'faris@ruangkit.io', password: 'wrong' });
    assert.equal(bad.ok, false);
    if (!bad.ok) {
      assert.equal(bad.status, 401);
    }

    const good = auth.login({ email: 'faris@ruangkit.io', password: 'secret123' });
    assert.equal(good.ok, true);
    if (good.ok) {
      assert.equal(good.token.split('.').length, 3);
      auth.logout(good.token);
      assert.equal(auth.authenticateBearer(good.token), null);
    }
  } finally {
    db.close();
  }
});

test('telemetryMappers parse live Shelly, PLC, and Zigbee payloads and tag coreId', () => {
  let state = createInitialAppState({ name: 'Faris', email: 'faris@ruangkit.io' }, [], '');

  const shellyRes = ingestMqttPacketIntoState(state, {
    coreId: 'core-a',
    topic: 'gateway-01/shelly/data',
    payloadText: JSON.stringify({
      _trace: { traceparent: '00-5018c198eb26a9a794c15f8b0b89ded2-f0a7ca47224c731c-01' },
      Voltage_C: 232.8,
      energy_kwh: 101.056,
      total_act_power: 420,
    }),
    receivedAtIso: nowIso(),
  });
  assert.ok(shellyRes);
  state = shellyRes.nextState;
  const shelly = state.devices.find((d) => d.id === 'mqtt-shelly');
  assert.equal(shelly?.metrics?.volt, 232.8);
  assert.equal(shelly?.metrics?.kwh, 101.056);
  assert.equal(shelly?.coreId, 'core-a');

  const shellyDiff = ingestMqttPacketIntoState(state, {
    coreId: 'core-a',
    topic: 'gateway-01/shelly/data',
    payloadText: JSON.stringify({ Frequency_B: 0, Voltage_B: 0 }),
    receivedAtIso: nowIso(),
  });
  assert.ok(shellyDiff);
  state = shellyDiff.nextState;
  assert.equal(state.devices.find((d) => d.id === 'mqtt-shelly')?.metrics?.volt, 232.8);

  const plcRes = ingestMqttPacketIntoState(state, {
    coreId: 'core-a',
    topic: 'gateway-01/plc-control/data',
    payloadText: JSON.stringify({ 'P1 Coil': false, 'P2 Coil': true }),
    receivedAtIso: nowIso(),
  });
  assert.ok(plcRes);
  state = plcRes.nextState;
  assert.equal(state.devices.find((d) => d.id === 'mqtt-plc-p2')?.isOn, true);

  const zigRes = ingestMqttPacketIntoState(state, {
    coreId: 'core-a',
    topic: 'gateway-01/0xa4c13831da1c823c/data',
    payloadText: JSON.stringify({ temperature: 27.9, humidity: 66.4, co2: 454, linkquality: 192 }),
    receivedAtIso: nowIso(),
  });
  assert.ok(zigRes);
  state = zigRes.nextState;
  assert.equal(state.thermostat.currentTemp, 27.9);
  assert.equal(state.devices.find((d) => d.id === 'mqtt-zigbee-0xa4c13831da1c823c')?.metrics?.co2, 454);
});

test('validateBrokerUrl, validateTuyaLocalIp, and validateCoreUrl block SSRF', () => {
  assert.equal(validateBrokerUrl('mqtts://broker.devoutsys.com:8883').ok, true);
  assert.equal(validateBrokerUrl('mqtt://127.0.0.1:1883').ok, false);
  assert.equal(validateBrokerUrl('http://broker.devoutsys.com').ok, false);

  assert.equal(validateTuyaLocalIp('192.168.1.50').ok, true);
  assert.equal(validateTuyaLocalIp('127.0.0.1').ok, false);
  assert.equal(validateTuyaLocalIp('169.254.169.254').ok, false);

  const ok = validateCoreUrl('https://core.ruangkit.example:8443/');
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.httpUrl, 'https://core.ruangkit.example:8443');
  }
  assert.equal(validateCoreUrl('http://127.0.0.1:8080').ok, false);
  assert.equal(validateCoreUrl('https://user:pass@core.example.com').ok, false);
});

test('SQLite Multi-Core 1-Door: flexible 0..N add/remove, restart persistence, and 5xx masking', async () => {
  const coreA = await startMockCoreServer({
    token: 'tok-core-a',
    zigbeeIeee: '0x00124b00a',
    zigbeeName: 'Living Switch A',
    tuyaId: 'bf111000aaa',
  });
  const coreB = await startMockCoreServer({
    token: 'tok-core-b',
    zigbeeIeee: '0x00124b00b',
    zigbeeName: 'Studio Switch B',
    tuyaId: 'bf222000bbb',
    failPublish: true,
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-db-'));
  const dbFile = path.join(tmpDir, 'ruangkit-test.db');

  let db1 = openSqliteDatabase(dbFile);
  let registry1 = new RuangKitCoreRegistry({
    coreRepo: new SqliteCoreRepository(db1),
    allowLoopbackForTest: true,
  });

  try {
    // Starts with 0 Cores until added flexibly by user
    assert.equal(registry1.listNodes().length, 0);

    const sharedJwks = new JwksService();
    const userRepo1 = new SqliteUserRepository(db1);
    const sessionRepo1 = new SqliteSessionRepository(db1);
    const wsRepo1 = new SqliteWorkspaceRepository(db1);
    const auth1 = new AuthUseCases(userRepo1, sessionRepo1, sharedJwks);
    const useCases1 = new WorkspaceUseCases(wsRepo1, userRepo1, registry1);

    registry1.onStatus((coreId, status) => useCases1.handleCoreStatusUpdate(coreId, status));
    registry1.onLog((coreId, entry) => useCases1.handleCoreLog(coreId, entry));
    registry1.onMqttPacket((coreId, pkt) => {
      void useCases1.handleIncomingMqttPacket(coreId, pkt);
    });
    registry1.onTuyaLocalData((coreId, evt) => useCases1.handleTuyaLocalData(coreId, evt));
    registry1.onZigbeeData((coreId, evt) => useCases1.handleCoreZigbeeData(coreId, evt));

    const reg = auth1.register({ name: 'Faris', email: 'faris@ruangkit.io', password: 'secret123' });
    assert.equal(reg.ok, true);
    if (!reg.ok) return;

    // 1. Add Core A and Core B -> saved in SQLite core_nodes
    let state = await useCases1.executeCommand(reg.user.id, 'core:add', {
      name: 'House Core',
      url: coreA.url,
      token: 'tok-core-a',
    });
    const coreAId = state.activeCoreId;
    assert.equal(state.cores.length, 1);
    assert.equal(state.coreStatus.status, 'connected');
    assert.equal(state.devices.some((d) => d.id === 'core-zb-0x00124b00a' && d.coreId === coreAId), true);

    state = await useCases1.executeCommand(reg.user.id, 'core:add', {
      name: 'Studio Core',
      url: coreB.url,
      token: 'tok-core-b',
    });
    const coreBId = state.activeCoreId;
    assert.equal(state.cores.length, 2);
    assert.notEqual(coreBId, coreAId);
    assert.equal(state.devices.some((d) => d.id === 'core-zb-0x00124b00b' && d.coreId === coreBId), true);

    // 2. Add a Room + configure Tuya Cloud on Core A + switch to Tuya Local + toggle devices across both Cores
    state = await useCases1.executeCommand(reg.user.id, 'room:add', { name: 'Rooftop', floor: 'F2' });
    state = await useCases1.executeCommand(reg.user.id, 'tuya:cloud:configure', {
      coreId: coreAId,
      region: 'sg',
      clientId: 'test-client-id',
      clientSecret: 'test-secret-0001',
    });
    state = await useCases1.executeCommand(reg.user.id, 'tuya:mode:switch', {
      deviceId: 'tuya-bf111000aaa',
      mode: 'local',
    });
    state = await useCases1.executeCommand(reg.user.id, 'device:toggle', { deviceId: 'tuya-bf111000aaa' });
    state = await useCases1.executeCommand(reg.user.id, 'device:toggle', { deviceId: 'core-zb-0x00124b00b' });
    assert.equal(coreA.calls.some((c) => c.path === '/api/v1/tuya/dps'), true);
    assert.equal(coreB.calls.some((c) => c.path === '/api/v1/zigbee/command'), true);

    const clientA = registry1.getClient(coreAId);
    assert.ok(clientA);
    const dbInsp = await clientA.inspectDatabase('core_logs', 10, createTraceparent());
    assert.equal(dbInsp.activeTable, 'core_logs');
    assert.equal(dbInsp.rows.length, 1);
    const conRes = await clientA.runConsoleCommand('status', createTraceparent());
    assert.equal(conRes.exitCode, 0);
    assert.equal(conRes.output.includes('RuangKitCore'), true);

    // 3. Upstream 500 error masks internal detail
    await assert.rejects(
      async () =>
        useCases1.executeCommand(reg.user.id, 'mqtt:publish', {
          coreId: coreBId,
          topic: 'gateway-01/plc-control/set',
          payload: { 'P1 Coil': true },
        }),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.status, 502);
        const problem = createProblem(err.status, err.title, err.detail, err.slug, '/ws', createTraceparent());
        assert.equal(problem.detail.includes('SECRET_INTERNAL_STACK'), false);
        return true;
      }
    );

    // 4. Incoming local MQTT packet from Core A updates SQLite workspace
    await useCases1.handleIncomingMqttPacket(coreAId, {
      coreId: coreAId,
      topic: 'gateway-01/plc-control/data',
      payloadText: JSON.stringify({ 'P1 Coil': true }),
      receivedAtIso: nowIso(),
    });

    // Close DB & clients to simulate full server restart
    registry1.removeCore('__noop__');
    for (const n of registry1.listNodes()) {
      registry1.getClient(n.id)?.disconnect();
    }
    db1.close();

    // 5. Reopen SQLite after simulated restart
    const db2 = openSqliteDatabase(dbFile);
    const userRepo2 = new SqliteUserRepository(db2);
    const sessionRepo2 = new SqliteSessionRepository(db2);
    const wsRepo2 = new SqliteWorkspaceRepository(db2);
    const coreRepo2 = new SqliteCoreRepository(db2);
    const auth2 = new AuthUseCases(userRepo2, sessionRepo2, sharedJwks);
    const registry2 = new RuangKitCoreRegistry({
      coreRepo: coreRepo2,
      allowLoopbackForTest: true,
    });
    const useCases2 = new WorkspaceUseCases(wsRepo2, userRepo2, registry2);

    try {
      // Session Bearer token survived restart!
      const authedUser = auth2.authenticateBearer(reg.token);
      assert.equal(authedUser?.id, reg.user.id);

      // Both Cores + saved Room + Devices + Core Logs survived restart!
      assert.equal(registry2.listNodes().length, 2);
      const restored = useCases2.getOrCreateWorkspace(reg.user.id);
      assert.equal(restored.rooms.some((r) => r.name === 'Rooftop'), true);
      assert.equal(restored.devices.find((d) => d.id === 'mqtt-plc-p1')?.isOn, true);
      assert.ok(registry2.getAllCachedLogs().length >= 1);

      // Remove Core B AND Core A -> flexible down to 0 Cores!
      let afterRemove = await useCases2.executeCommand(reg.user.id, 'core:remove', { coreId: coreBId });
      assert.equal(afterRemove.cores.length, 1);
      assert.equal(afterRemove.devices.some((d) => d.coreId === coreBId), false);

      afterRemove = await useCases2.executeCommand(reg.user.id, 'core:remove', { coreId: coreAId });
      assert.equal(afterRemove.cores.length, 0);
      assert.equal(afterRemove.activeCoreId, '');
      assert.equal(coreRepo2.list().length, 0);

      // Pure mappers check
      const localPush = applyTuyaLocalDataToState(afterRemove, {
        coreId: coreAId,
        deviceId: 'bf111000aaa',
        dps: { '1': false, '19': 315 },
        online: true,
        receivedAtIso: nowIso(),
      });
      assert.equal(localPush.nextState.devices.find((d) => d.id === 'tuya-bf111000aaa')?.wattage, 31.5);
      const cloudPush = applyTuyaCloudEventToState(localPush.nextState, {
        coreId: coreAId,
        deviceId: 'bf111000aaa',
        status: [{ code: 'switch_1', value: true }],
        receivedAtIso: nowIso(),
      });
      assert.equal(cloudPush.nextState.devices.find((d) => d.id === 'tuya-bf111000aaa')?.isOn, true);
      assert.ok(upsertTuyaCloudDevices(cloudPush.nextState, [], () => false));
    } finally {
      for (const n of registry2.listNodes()) {
        registry2.getClient(n.id)?.disconnect();
      }
      db2.close();
    }
  } finally {
    try {
      db1.close();
    } catch {
      // already closed
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await coreA.close();
    await coreB.close();
  }
});

test('Dual-Broker Cloud MQTT: shared subscriptions, SQLite config persistence, batch telemetry, and downlink RPC commands', async () => {
  assert.deepEqual(buildCloudMqttSubscriptions('ruangkit-cloud', true), [
    '$share/ruangkit-cloud/ruangkit/v1/cores/+/telemetry',
    '$share/ruangkit-cloud/ruangkit/v1/cores/+/state',
    '$share/ruangkit-cloud/ruangkit/v1/cores/+/ack',
  ]);
  assert.deepEqual(buildCloudMqttSubscriptions('ruangkit-cloud', false), [
    'ruangkit/v1/cores/+/telemetry',
    'ruangkit/v1/cores/+/state',
    'ruangkit/v1/cores/+/ack',
  ]);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-cmqtt-'));
  const dbFile = path.join(tmpDir, 'cmqtt.db');

  try {
    const db1 = openSqliteDatabase(dbFile);
    const cloudRepo1 = new SqliteCloudMqttRepository(db1);
    cloudRepo1.save({
      brokerUrl: 'mqtts://broker.devoutsys.com:8883',
      username: 'cloud-svc',
      password: 'secret-broker-password',
      clientGroup: 'ruangkit-cloud',
      useSharedSub: true,
      updatedAt: nowIso(),
    });
    db1.close();

    const db2 = openSqliteDatabase(dbFile);
    const cloudRepo2 = new SqliteCloudMqttRepository(db2);
    const reloaded = cloudRepo2.get();
    assert.ok(reloaded);
    assert.equal(reloaded.brokerUrl, 'mqtts://broker.devoutsys.com:8883');
    assert.equal(reloaded.clientGroup, 'ruangkit-cloud');
    assert.equal(reloaded.useSharedSub, true);

    const publishedCommands: Array<{
      coreKey: string;
      action: string;
      payload: Record<string, unknown>;
      traceparent: string;
    }> = [];
    const statusListeners = new Set<(st: CloudMqttBrokerState) => void>();
    let bridgeStatus: CloudMqttBrokerState = {
      status: 'connected',
      brokerUrl: reloaded.brokerUrl,
      usernameSet: true,
      clientGroup: reloaded.clientGroup,
      useSharedSub: true,
      connectedCoreKeys: ['edge-warehouse-01'],
      messageCount: 0,
    };

    const fakeBridge: ICloudMqttBridge = {
      async configure(cfg: CloudMqttConnectConfig) {
        bridgeStatus = { ...bridgeStatus, brokerUrl: cfg.brokerUrl, status: 'connected' };
        return bridgeStatus;
      },
      getStatus() {
        return bridgeStatus;
      },
      getPersistedConfig(): StoredCloudMqttConfig | undefined {
        return reloaded;
      },
      async publishCoreCommand(coreKey, action, payload, traceparent) {
        publishedCommands.push({ coreKey, action, payload, traceparent });
      },
      onStatus(listener) {
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      },
      onTelemetry(_listener: (coreKey: string, batch: CloudTelemetryBatchEnvelope) => void) {
        return () => {};
      },
      onCoreState(_listener: (coreKey: string, state: CloudCoreStateEnvelope) => void) {
        return () => {};
      },
      onAck(_listener: (coreKey: string, ack: CloudCommandAckEnvelope) => void) {
        return () => {};
      },
      close() {},
    };

    const userRepo = new SqliteUserRepository(db2);
    const sessionRepo = new SqliteSessionRepository(db2);
    const wsRepo = new SqliteWorkspaceRepository(db2);
    const coreRepo = new SqliteCoreRepository(db2);
    const registry = new RuangKitCoreRegistry({
      coreRepo,
      cloudMqttBridge: fakeBridge,
      allowLoopbackForTest: true,
    });
    const auth = new AuthUseCases(userRepo, sessionRepo);
    const useCases = new WorkspaceUseCases(wsRepo, userRepo, registry, fakeBridge);

    const reg = auth.register({ name: 'Faris', email: 'faris2@ruangkit.io', password: 'secret123' });
    assert.equal(reg.ok, true);
    if (!reg.ok) return;

    // 1. Add a Core over Cloud MQTT ONLY (no public HTTP port / reverse proxy required)
    let state = await useCases.executeCommand(reg.user.id, 'core:add', {
      name: 'Warehouse Edge',
      coreKey: 'edge-warehouse-01',
      transportMode: 'cloud-mqtt',
    });
    assert.equal(state.cores.length, 1);
    assert.equal(state.cores[0].transportMode, 'cloud-mqtt');
    assert.equal(state.cores[0].coreKey, 'edge-warehouse-01');
    assert.equal(state.cores[0].status, 'connected');
    assert.equal(publishedCommands.some((c) => c.action === 'state:sync' && c.coreKey === 'edge-warehouse-01'), true);

    // 2. Receive Core state snapshot over Cloud MQTT Broker -> hydrates Zigbee device
    useCases.handleCloudCoreState('edge-warehouse-01', {
      online: true,
      coreKey: 'edge-warehouse-01',
      timestamp: nowIso(),
      snapshot: {
        version: '1.2.0',
        coreKey: 'edge-warehouse-01',
        uptimeSec: 120,
        tuyaLocalOnline: 0,
        discoveredLan: [],
        tuyaDevices: [],
        zigbeeOnline: true,
        zigbeePermitJoinSeconds: 0,
        zigbeeDevices: [
          {
            ieeeAddress: '0x00124b999',
            friendlyName: 'Warehouse Light',
            online: true,
            metrics: { state: 'OFF', linkquality: 210 },
            receivedAtIso: nowIso(),
          },
        ],
        logs: [],
      },
    });

    // 3. Receive coalesced telemetry batch over Cloud MQTT Broker
    await useCases.handleCloudTelemetryBatch('edge-warehouse-01', {
      coreKey: 'edge-warehouse-01',
      sentAtIso: nowIso(),
      packets: [
        {
          kind: 'mqtt',
          topic: 'gateway-01/plc-control/data',
          payloadText: JSON.stringify({ 'P1 Coil': true }),
          receivedAtIso: nowIso(),
        },
        {
          kind: 'zigbee',
          ieeeAddress: '0x00124b999',
          friendlyName: 'Warehouse Light',
          online: true,
          metrics: { state: 'ON', linkquality: 220 },
          receivedAtIso: nowIso(),
        },
      ],
    });

    state = useCases.getOrCreateWorkspace(reg.user.id);
    assert.equal(state.devices.find((d) => d.id === 'mqtt-plc-p1')?.isOn, true);
    assert.equal(state.devices.find((d) => d.id === 'core-zb-0x00124b999')?.isOn, true);

    // 4. Toggle Zigbee device from Cloud UI -> sends downlink RPC via Cloud MQTT Broker
    state = await useCases.executeCommand(reg.user.id, 'device:toggle', {
      deviceId: 'core-zb-0x00124b999',
    });
    assert.equal(state.devices.find((d) => d.id === 'core-zb-0x00124b999')?.isOn, false);
    const zbCmd = publishedCommands.find(
      (c) => c.coreKey === 'edge-warehouse-01' && c.action === 'zigbee:command'
    );
    assert.ok(zbCmd);
    assert.deepEqual(zbCmd.payload, {
      device: '0x00124b999',
      payload: { state: 'OFF' },
    });

    // 5. Add a Core with ONLY Domain URL + Bearer Token: coreKey & Cloud MQTTS telemetry auto-link
    const hybridMock = await startMockCoreServer({
      token: 'tok-villa',
      zigbeeIeee: '0x00124b777',
      zigbeeName: 'Villa Gate',
      tuyaId: 'bf777',
      coreKey: 'villa-core-01',
    });
    try {
      state = await useCases.executeCommand(reg.user.id, 'core:add', {
        name: 'Villa Core',
        url: hybridMock.url,
        token: 'tok-villa',
      });
      const villaNode = state.cores.find((c) => c.coreKey === 'villa-core-01');
      assert.equal(villaNode?.coreKey, 'villa-core-01');
      assert.equal(villaNode?.transportMode, 'hybrid');
      assert.equal(
        hybridMock.calls.some((c) => c.path === '/api/v1/cloud-mqtt/configure'),
        true,
        'core:add should auto-sync persisted Cloud MQTTS config to Direct Core'
      );

      // Direct device management goes straight to Core Domain HTTP
      const beforeMqttCount = publishedCommands.length;
      state = await useCases.executeCommand(reg.user.id, 'device:toggle', {
        deviceId: 'core-zb-0x00124b777',
      });
      assert.equal(hybridMock.calls.some((c) => c.path === '/api/v1/zigbee/command'), true);
      assert.equal(publishedCommands.length, beforeMqttCount);

      // Live telemetry still arrives via Cloud MQTTS Broker
      await useCases.handleCloudTelemetryBatch('villa-core-01', {
        coreKey: 'villa-core-01',
        sentAtIso: nowIso(),
        packets: [
          {
            kind: 'zigbee',
            ieeeAddress: '0x00124b777',
            friendlyName: 'Villa Gate',
            online: true,
            metrics: { state: 'ON', linkquality: 245 },
            receivedAtIso: nowIso(),
          },
        ],
      });
      state = useCases.getOrCreateWorkspace(reg.user.id);
      assert.equal(state.devices.find((d) => d.id === 'core-zb-0x00124b777')?.isOn, true);
    } finally {
      await hybridMock.close();
    }

    for (const n of registry.listNodes()) {
      registry.getClient(n.id)?.disconnect();
    }
    db2.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Cloud OpenAPI 3.1.0 spec documents every REST endpoint, WS action, and Cloud MQTT channel without secrets', () => {
  const spec = buildCloudOpenApiSpec();
  assert.equal(spec.openapi, '3.1.0');

  // Verify every REST path from CLOUD_REST_ENDPOINTS is defined
  const paths = spec.paths as Record<string, Record<string, unknown>>;
  for (const entry of CLOUD_REST_ENDPOINTS) {
    const [method, rawPath] = entry.split(' ');
    assert.ok(paths[rawPath], `Missing OpenAPI path: ${rawPath}`);
    assert.ok(paths[rawPath][method.toLowerCase()], `Missing method ${method} on ${rawPath}`);
  }

  // Verify /ws RFC 6455 handshake + complete WS_CLIENT_ACTIONS coverage
  const wsGet = paths['/ws']?.get as Record<string, unknown>;
  assert.ok(wsGet, 'Missing /ws endpoint in OpenAPI paths');
  const wsActions = wsGet['x-ws-actions'] as Record<string, unknown>;
  assert.equal(Object.keys(wsActions).length, WS_CLIENT_ACTIONS.length);
  for (const action of WS_CLIENT_ACTIONS) {
    assert.ok(wsActions[action], `Missing WS action in OpenAPI spec: ${action}`);
  }

  // Verify Cloud MQTT webhooks & non-REST channels
  const webhooks = spec.webhooks as Record<string, unknown>;
  assert.ok(webhooks.cloudMqttCoreState);
  assert.ok(webhooks.cloudMqttTelemetryBatch);
  assert.ok(webhooks.cloudMqttCommandAck);
  assert.ok(webhooks.cloudMqttDownlinkCommand);

  const nonRest = spec['x-non-rest-channels'] as {
    cloudMqttBroker: { subscriptions: Array<{ topic: string }>; publications: Array<{ rpcActions: string[] }> };
  };
  assert.equal(nonRest.cloudMqttBroker.subscriptions.length, 3);
  assert.deepEqual(nonRest.cloudMqttBroker.publications[0].rpcActions, [...CLOUD_MQTT_CORE_RPC_ACTIONS]);

  // Verify JWKS discovery endpoints & ProblemDetail & zero secrets leak
  assert.ok(paths['/.well-known/jwks.json']?.get);
  assert.ok(paths['/api/auth/jwks.json']?.get);
  assert.ok(spec.components.schemas.JwksDocument);
  assert.ok(spec.components.schemas.ProblemDetail);
  const serialized = JSON.stringify(spec);
  assert.ok(!serialized.includes('CORE_AUTH_TOKEN='), 'OpenAPI spec must not contain secret values');
});

test('Workspace starts with zero hardcoded factory seeds, prunes legacy seeds on load, and supports Scene + 0-Room CRUD', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-clean-'));
  const dbFile = path.join(tmpDir, 'clean.db');
  const db = openSqliteDatabase(dbFile);

  try {
    const userRepo = new SqliteUserRepository(db);
    const sessionRepo = new SqliteSessionRepository(db);
    const wsRepo = new SqliteWorkspaceRepository(db);
    const coreRepo = new SqliteCoreRepository(db);
    const jwks = new JwksService();
    const auth = new AuthUseCases(userRepo, sessionRepo, jwks);
    const registry = new RuangKitCoreRegistry({ coreRepo, allowLoopbackForTest: true });
    const useCases = new WorkspaceUseCases(wsRepo, userRepo, registry);

    // 1. Fresh user starts completely clean (zero hardcoded rooms, widgets, scenes, automations, boot logs)
    const reg = auth.register({ name: 'Budi', email: 'budi@ruangkit.io', password: 'password123' });
    assert.equal(reg.ok, true);
    if (!reg.ok) return;

    const initialState = useCases.getOrCreateWorkspace(reg.user.id);
    assert.equal(initialState.rooms.length, 0);
    assert.equal(initialState.widgets.length, 0);
    assert.equal(initialState.scenes.length, 0);
    assert.equal(initialState.automations.length, 0);
    assert.equal(initialState.activityLogs.length, 0);
    assert.equal(initialState.thermostat.mcuId, '');

    // 2. Simulate an existing persisted workspace still containing legacy factory seeds
    wsRepo.set(reg.user.id, {
      ...initialState,
      rooms: [
        { id: 'room-living', homeId: 'home-main', name: 'Living', floor: 'F1', targetTemp: 24, icon: 'sofa', mapX: 25, mapY: 30 },
        { id: 'room-custom', homeId: 'home-main', name: 'Lab', floor: 'F1', targetTemp: 24, icon: 'cpu', mapX: 50, mapY: 50 },
      ],
      widgets: [
        { id: 'wgt-shelly-watt', title: 'Main Power', type: 'value', mcuId: 'mcu-shelly', virtualPin: 'W', roomId: 'all', accent: 'amber' },
      ],
      scenes: [
        { id: 'scene-all-off', name: 'Coils Off', accent: 'coral', icon: 'moon', actions: [] },
        { id: 'scene-p1-on', name: 'PLC P1 On', accent: 'blue', icon: 'sun', actions: [] },
      ],
      automations: [
        {
          id: 'auto-co2-alert',
          name: 'CO2 High',
          enabled: true,
          icon: 'cpu',
          trigger: { type: 'virtualPin', sourceId: 'x', sourceLabel: 'x', pin: 'CO2', operator: '>', threshold: 800 },
          action: { type: 'device', targetId: 'y', targetLabel: 'y', value: true },
        },
      ],
      activityLogs: [
        {
          id: 'log-boot-1',
          timestamp: nowIso(),
          deviceOrPlace: 'Workspace',
          roomName: 'Gateway 01',
          source: 'Auth',
          sourceDetail: 'Session Ready',
          statusLabel: 'Active',
          badgeTone: 'green',
        },
      ],
      thermostat: { ...initialState.thermostat, mcuId: 'mcu-zigbee-0xa4c13831da1c823c', virtualPin: 'TEMP' },
    });

    const pruned = useCases.getOrCreateWorkspace(reg.user.id);
    assert.deepEqual(pruned.rooms.map((r) => r.id), ['room-custom']);
    assert.equal(pruned.widgets.length, 0);
    assert.equal(pruned.scenes.length, 0);
    assert.equal(pruned.automations.length, 0);
    assert.equal(pruned.activityLogs.length, 0);
    assert.equal(pruned.thermostat.mcuId, '');

    // 3. Delete remaining custom room -> flexible down to 0 rooms
    const afterRoomDel = await useCases.executeCommand(reg.user.id, 'room:delete', { roomId: 'room-custom' });
    assert.equal(afterRoomDel.rooms.length, 0);

    // 4. Create & delete Scene backed by SQLite DB
    const afterSceneAdd = await useCases.executeCommand(reg.user.id, 'scene:add', {
      name: 'Night Mode',
      accent: 'purple',
      icon: 'moon',
      actions: [],
    });
    assert.equal(afterSceneAdd.scenes.length, 1);
    assert.equal(afterSceneAdd.scenes[0].name, 'Night Mode');
    const sceneId = afterSceneAdd.scenes[0].id;

    const afterSceneRun = await useCases.executeCommand(reg.user.id, 'scene:run', { sceneId });
    assert.ok(afterSceneRun.scenes[0].lastTriggered);

    const afterSceneDel = await useCases.executeCommand(reg.user.id, 'scene:delete', { sceneId });
    assert.equal(afterSceneDel.scenes.length, 0);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('tuyaMapper safely handles JSON null slices and objects from ruangkit-core snapshots (trace 0760aa5e regression)', () => {
  const initial = createInitialAppState({ name: 'Faris', email: 'faris@ruangkit.io' }, [], 'core-primary');
  const malformedSnapshot = JSON.parse(
    JSON.stringify({
      version: '1.2.0',
      coreKey: 'villa-core',
      uptimeSec: 100,
      mqttStatus: {
        status: 'connected',
        brokerUrl: 'mqtt://127.0.0.1:1883',
        protocolVersion: 5,
        messageCount: 0,
        topicsSeen: null,
      },
      mqttPackets: null,
      tuyaCloudStatus: {
        cloudStatus: 'connected',
        region: 'sg',
        pulsarStatus: 'disconnected',
        clientIdSet: true,
      },
      tuyaCloudDevices: [
        {
          id: 'bfir001',
          name: 'Living IR Blaster',
          category: 'wnykq',
          productName: 'Smart IR',
          online: true,
          ip: '10.10.1.88',
          hasLocalKey: true,
          status: null,
        },
      ],
      tuyaLocalOnline: 1,
      discoveredLan: null,
      tuyaDevices: [
        {
          deviceId: 'bfir001',
          name: 'Living IR Blaster',
          ip: '10.10.1.88',
          version: '3.3',
          online: true,
          dps: null,
        },
      ],
      zigbeeOnline: false,
      zigbeePermitJoinSeconds: 0,
      zigbeeDevices: [
        {
          ieeeAddress: '0x00124b001',
          friendlyName: 'Door Sensor',
          online: true,
          metrics: null,
          receivedAtIso: nowIso(),
        },
      ],
      logs: null,
    })
  );

  const hydrated = applyCoreSnapshotToState(initial, malformedSnapshot);
  const irDev = hydrated.devices.find((d) => d.tuyaDeviceId === 'bfir001');
  assert.ok(irDev);
  assert.equal(irDev.name, 'Living IR Blaster');
  assert.deepEqual(hydrated.mqttStatus.topicsSeen, []);
  assert.equal(hydrated.devices.some((d) => d.id === 'core-zb-0x00124b001'), true);

  const cloudEvent = applyTuyaCloudEventToState(hydrated, {
    coreId: 'core-primary',
    deviceId: 'bfir001',
    status: null as unknown as [],
    receivedAtIso: nowIso(),
  });
  assert.equal(cloudEvent.eventLog.summary, 'online');
});

test('RuangKitCoreClient sanitizes Cloudflare HTML 502 pages and falls back to Cloud MQTTS in hybrid mode', async () => {
  const cf502Html = [
    '<!DOCTYPE html>',
    '<html lang="en-US">',
    '<head><title>farismunir.my.id | 502: Bad gateway</title></head>',
    '<body><h1>Bad gateway Error code 502</h1></body>',
    '</html>',
  ].join('\n');

  const proxyServer = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/api/v1/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          version: '1.2.0',
          coreKey: 'core-c38f555d',
          uptimeSec: 60,
          tuyaLocalOnline: 0,
          discoveredLan: [],
          tuyaDevices: [],
          zigbeeOnline: true,
          zigbeePermitJoinSeconds: 0,
          zigbeeDevices: [],
          logs: [],
        })
      );
      return;
    }
    res.writeHead(502, { 'Content-Type': 'text/html; charset=UTF-8' });
    res.end(cf502Html);
  });

  await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
  const addr = proxyServer.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Hybrid Core with connected Cloud MQTTS falls back cleanly on HTML 502
    const published: Array<{ coreKey: string; action: string; payload: Record<string, unknown> }> = [];
    const connectedBridge: ICloudMqttBridge = {
      async configure(cfg) {
        return {
          status: 'connected',
          brokerUrl: cfg.brokerUrl,
          usernameSet: Boolean(cfg.username),
          clientGroup: cfg.clientGroup || 'ruangkit-cloud',
          useSharedSub: true,
          connectedCoreKeys: ['core-c38f555d'],
          messageCount: 0,
        };
      },
      getStatus() {
        return {
          status: 'connected',
          brokerUrl: 'mqtts://broker.devoutsys.com:8883',
          usernameSet: true,
          clientGroup: 'ruangkit-cloud',
          useSharedSub: true,
          connectedCoreKeys: ['core-c38f555d'],
          messageCount: 0,
        };
      },
      getPersistedConfig() {
        return undefined;
      },
      async publishCoreCommand(coreKey, action, payload) {
        published.push({ coreKey, action, payload });
      },
      onStatus() {
        return () => {};
      },
      onTelemetry() {
        return () => {};
      },
      onCoreState() {
        return () => {};
      },
      onAck() {
        return () => {};
      },
      close() {},
    };

    const hybridClient = new RuangKitCoreClient({
      id: 'core-hybrid-502',
      name: 'Devoutsys Core',
      cloudMqtt: connectedBridge,
      allowLoopbackForTest: true,
    });
    await hybridClient.configure({
      name: 'Devoutsys Core',
      url: baseUrl,
      token: 'tok-502',
      coreKey: 'core-c38f555d',
      transportMode: 'hybrid',
    });

    await hybridClient.setTuyaLocalDps('bf123456', 1, true, createTraceparent());
    await hybridClient.connectTuyaLocal(
      {
        deviceId: 'bf123456',
        localKey: '1234567890abcdef',
        ip: '10.10.1.88',
        version: '3.3',
      },
      createTraceparent()
    );

    assert.equal(published.length, 2);
    assert.deepEqual(published[0], {
      coreKey: 'core-c38f555d',
      action: 'tuya:dps',
      payload: { deviceId: 'bf123456', dpIndex: 1, value: true },
    });
    assert.equal(published[1].coreKey, 'core-c38f555d');
    assert.equal(published[1].action, 'tuya:local:connect');
    assert.equal(published[1].payload.deviceId, 'bf123456');

    // 2. Direct-HTTP-only Core (no Cloud MQTTS) throws sanitized AppError(502) without raw HTML
    const httpOnlyClient = new RuangKitCoreClient({
      id: 'core-http-502',
      name: 'Devoutsys Core',
      allowLoopbackForTest: true,
    });
    await httpOnlyClient.configure({
      name: 'Devoutsys Core',
      url: baseUrl,
      token: 'tok-502',
      transportMode: 'http',
    });

    await assert.rejects(
      async () => httpOnlyClient.setTuyaLocalDps('bf123456', 1, true, createTraceparent()),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.status, 502);
        assert.equal(err.detail.includes('farismunir.my.id | 502: Bad gateway'), true);
        assert.equal(err.detail.includes('<!DOCTYPE html>'), false);
        assert.equal(err.detail.includes('<html'), false);
        return true;
      }
    );
  } finally {
    await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
  }
});

test('CoreInstallerService safely generates manifest, sanitized install scripts, pure-Node tar.gz/zip bundles, and blocks path traversal', () => {
  // 1. Origin & MQTT URL sanitization prevents shell injection and credential leaks
  assert.equal(
    sanitizeOrigin({ forwardedProto: 'https', forwardedHost: 'cloud.ruangkit.io' }),
    'https://cloud.ruangkit.io'
  );
  assert.equal(
    sanitizeOrigin({ forwardedProto: 'https', forwardedHost: 'evil.com;rm -rf /', fallbackPort: 3000 }),
    'http://127.0.0.1:3000'
  );
  assert.equal(
    sanitizeOrigin({ forwardedProto: 'https', forwardedHost: '$(whoami).evil.com', fallbackPort: 3000 }),
    'http://127.0.0.1:3000'
  );
  assert.equal(
    sanitizePublicMqttUrl('mqtts://broker.ruangkit.io:8883'),
    'mqtts://broker.ruangkit.io:8883'
  );
  assert.equal(
    sanitizePublicMqttUrl('mqtts://admin:supersecret@broker.ruangkit.io:8883'),
    ''
  );
  assert.equal(sanitizePublicMqttUrl('mqtts://broker.io;echo pwned'), '');

  // 2. Manifest lists version 1.3.0 & all 6 Linux/macOS/Windows targets
  const svc = new CoreInstallerService(process.cwd());
  const manifest = svc.getManifest('https://cloud.ruangkit.io', 'mqtts://broker.ruangkit.io:8883');
  assert.equal(manifest.version, '1.3.0');
  assert.equal(manifest.cloudBaseUrl, 'https://cloud.ruangkit.io');
  assert.equal(manifest.cloudMqttUrl, 'mqtts://broker.ruangkit.io:8883');
  assert.equal(manifest.binaries.length, 6);
  assert.equal(manifest.commands.unix, 'curl -fsSL https://cloud.ruangkit.io/api/installer/core/install.sh | sh');
  assert.equal(manifest.commands.windows, 'irm https://cloud.ruangkit.io/api/installer/core/install.ps1 | iex');

  // 3. Rendered install scripts inject validated origin and never leave raw placeholders
  const sh = svc.renderInstallScript('sh', 'https://cloud.ruangkit.io', 'mqtts://broker.ruangkit.io:8883');
  assert.equal(sh.includes('DEFAULT_CLOUD_URL="https://cloud.ruangkit.io"'), true);
  assert.equal(sh.includes('DEFAULT_CLOUD_MQTT_URL="mqtts://broker.ruangkit.io:8883"'), true);
  assert.equal(sh.includes('__RUANGKIT_CLOUD_URL__'), false);
  assert.equal(sh.includes('case "$RUANGKIT_CLOUD_URL" in'), true);

  const ps1 = svc.renderInstallScript('ps1', 'https://cloud.ruangkit.io', 'mqtts://user:secret@broker.ruangkit.io:8883');
  assert.equal(ps1.includes('$DefaultCloudUrl = "https://cloud.ruangkit.io"'), true);
  assert.equal(ps1.includes('$DefaultCloudMqttUrl = ""'), true);
  assert.equal(ps1.includes('$DefaultCloudUrl -notmatch "^__RUANGKIT_"'), true);
  assert.equal(ps1.includes('secret'), false);

  const gcsSvc = new CoreInstallerService(process.cwd(), {
    publicAssetBaseUrl: 'https://storage.googleapis.com/farismnrr-storage/ruangkit-core',
  });
  const gcsManifest = gcsSvc.getManifest('https://cloud.ruangkit.io');
  assert.equal(
    gcsManifest.commands.windows,
    'irm https://storage.googleapis.com/farismnrr-storage/ruangkit-core/install.ps1 | iex'
  );
  assert.equal(
    gcsManifest.commands.unix,
    'curl -fsSL https://storage.googleapis.com/farismnrr-storage/ruangkit-core/install.sh | sh'
  );
  assert.equal(
    gcsManifest.bundleZipUrl,
    'https://storage.googleapis.com/farismnrr-storage/ruangkit-core/ruangkit-core-v1.3.0.zip'
  );
  const gcsPs1 = gcsSvc.renderInstallScript('ps1', '');
  assert.equal(
    gcsPs1.includes('$DefaultAssetBaseUrl = "https://storage.googleapis.com/farismnrr-storage/ruangkit-core"'),
    true
  );

  // 4. Pure-Node .tar.gz and .zip bundles include Core sources + sysmgr + installer and exclude .env / *.db
  const tgz = svc.buildCoreBundle('tar.gz');
  assert.equal(tgz.filename, 'ruangkit-core-v1.3.0.tar.gz');
  assert.equal(tgz.buffer[0], 0x1f);
  assert.equal(tgz.buffer[1], 0x8b);
  const tarRaw = zlib.gunzipSync(tgz.buffer).toString('utf8');
  assert.equal(tarRaw.includes('ruangkit-core/cmd/ruangkit-core/main.go'), true);
  assert.equal(tarRaw.includes('ruangkit-core/internal/sysmgr/addons.go'), true);
  assert.equal(tarRaw.includes('ruangkit-core/installer/install.sh'), true);
  assert.equal(tarRaw.includes('ruangkit-core/.env\0'), false);

  const zip = svc.buildCoreBundle('zip');
  assert.equal(zip.filename, 'ruangkit-core-v1.3.0.zip');
  assert.equal(zip.buffer[0], 0x50);
  assert.equal(zip.buffer[1], 0x4b);
  assert.equal(zip.buffer[2], 0x03);
  assert.equal(zip.buffer[3], 0x04);
  assert.equal(zip.buffer.toString('latin1').includes('ruangkit-core/cmd/ruangkit-core/main.go'), true);

  // 5. Binary asset allowlist blocks traversal & malformed filenames
  assert.equal(svc.resolveBinaryAsset('../server.ts'), null);
  assert.equal(svc.resolveBinaryAsset('../../package.json'), null);
  assert.equal(svc.resolveBinaryAsset('ruangkit-core-linux-amd64.exe'), null);
  assert.equal(svc.resolveBinaryAsset('ruangkit-core-windows-amd64'), null);

  // 6. Real prebuilt binaries & clickable OS installers (Windows .exe, macOS .app, Linux .deb)
  assert.equal(manifest.prebuiltAvailableCount, 6);
  assert.equal(manifest.packages.filter((p) => p.available).length, 8);

  const winPkg = svc.buildClickablePackage('windows-amd64-exe', 'https://cloud.ruangkit.io');
  assert.ok(winPkg && winPkg.kind === 'file');
  assert.equal(winPkg.filename, 'RuangKitCore-Setup-windows-amd64.exe');

  const macPkg = svc.buildClickablePackage(
    'macos-arm64-app',
    'https://cloud.ruangkit.io',
    'mqtts://broker.ruangkit.io:8883'
  );
  assert.ok(macPkg && macPkg.kind === 'buffer');
  assert.equal(macPkg.filename, 'RuangKitCore-Installer-macOS-arm64.zip');
  assert.equal(macPkg.buffer[0], 0x50);
  assert.equal(macPkg.buffer[1], 0x4b);
  assert.equal(
    macPkg.buffer.toString('latin1').includes('Install RuangKitCore.app/Contents/Resources/ruangkit-core'),
    true
  );

  const debPkg = svc.buildClickablePackage('linux-amd64-deb', 'https://cloud.ruangkit.io');
  assert.ok(debPkg && debPkg.kind === 'file');
  assert.equal(debPkg.filename, 'ruangkit-core_1.3.0_amd64.deb');

  assert.equal(svc.buildClickablePackage('../evil', 'https://cloud.ruangkit.io'), null);
});

test('JwksService persists ES256 signing key in SQLite so kid and issued JWTs survive server restarts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-jwks-'));
  const dbFile = path.join(tmpDir, 'jwks.db');
  try {
    const db1 = openSqliteDatabase(dbFile);
    const jwks1 = new JwksService(undefined, db1);
    const kid1 = jwks1.getJwks().keys[0]?.kid;
    const token = jwks1.signJwt({
      sub: 'usr-123',
      name: 'Faris',
      email: 'faris@ruangkit.io',
      role: 'Administrator',
      jti: 'jti-abc',
      ttlSeconds: 3600,
    });
    db1.close();

    // Simulate server restart reopening the same SQLite database
    const db2 = openSqliteDatabase(dbFile);
    try {
      const jwks2 = new JwksService(undefined, db2);
      const kid2 = jwks2.getJwks().keys[0]?.kid;
      assert.equal(kid2, kid1);
      const verified = jwks2.verifyJwt(token);
      assert.ok(verified);
      assert.equal(verified.sub, 'usr-123');
      assert.equal(verified.jti, 'jti-abc');
    } finally {
      db2.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});




