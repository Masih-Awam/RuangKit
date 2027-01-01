import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { describe, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createTraceparent } from '@ruangkit/contracts';
import { openSqliteDatabase } from '../../../src/infrastructure/SqliteDatabase.ts';
import {
  SqliteCoreRepository,
  SqliteSessionRepository,
  SqliteUserRepository,
  SqliteWorkspaceRepository,
} from '../../../src/infrastructure/repositories.ts';
import { JwksService } from '../../../src/infrastructure/JwksService.ts';
import { AuthUseCases } from '../../../src/features/auth/AuthUseCases.ts';
import { NexusOidcClient } from '../../../src/features/auth/NexusOidcClient.ts';
import { NexusDeviceManager } from '../../../src/features/auth/NexusDeviceManager.ts';
import { registerAuthRoutes } from '../../../src/features/auth/authRoutes.ts';
import { registerWorkspaceRoutes } from '../../../src/features/workspace/workspaceRoutes.ts';
import { registerCoreRoutes } from '../../../src/features/core/coreRoutes.ts';
import { WorkspaceUseCases } from '../../../src/features/workspace/WorkspaceUseCases.ts';
import { RuangKitCoreRegistry } from '../../../src/infrastructure/RuangKitCoreRegistry.ts';
import { WebSocketGateway } from '../../../src/infrastructure/WebSocketGateway.ts';
import { TraceErrorLogger } from '../../../src/infrastructure/TraceErrorLogger.ts';
import { CloudMqttManager } from '../../../src/infrastructure/CloudMqttManager.ts';
import { CANONICAL_NEXUS_ISSUER } from '../../../src/features/auth/legacyIdentityBinding.ts';
import { ALL_MIGRATIONS } from '../../../src/infrastructure/migrations/index.ts';
import { migration006NexusSsoWorkspaces } from '../../../src/infrastructure/migrations/006_nexus_sso_workspaces.ts';
import type { IRuangKitCoreClient } from '../../../src/domain/ports.ts';

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

async function createMockOidcServer(options: { emailVerified: boolean }) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'nexus-test-key', alg: 'RS256', use: 'sig' };
  let pollHits = 0;
  const revokedTokens: string[] = [];

  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const issuer = `http://127.0.0.1:${port}/oidc`;

  app.get('/oidc/.well-known/openid-configuration', (_req, res) => {
    res.json({
      issuer,
      device_authorization_endpoint: `${issuer}/device_authorization`,
      token_endpoint: `${issuer}/token`,
      userinfo_endpoint: `${issuer}/userinfo`,
      jwks_uri: `${issuer}/jwks.json`,
      revocation_endpoint: `${issuer}/revoke`,
    });
  });

  app.get('/oidc/jwks.json', (_req, res) => {
    res.json({ keys: [jwk] });
  });

  app.post('/oidc/device_authorization', (_req, res) => {
    res.json({
      device_code: 'dev-code-123',
      user_code: 'ABCD-1234',
      verification_uri: `${issuer}/verify`,
      verification_uri_complete: `${issuer}/verify?user_code=ABCD-1234`,
      expires_in: 300,
      interval: 1,
    });
  });

  app.post('/oidc/token', (_req, res) => {
    pollHits += 1;
    if (pollHits === 1) {
      res.status(400).json({ error: 'authorization_pending' });
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'nexus-test-key' }));
    const payload = b64url(
      JSON.stringify({
        iss: issuer,
        sub: 'nexus-sub-oidc-1',
        aud: 'ruangkit',
        iat: now,
        exp: now + 300,
      })
    );
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
    res.json({
      access_token: 'nexus-access-tok',
      refresh_token: 'nexus-refresh-tok',
      id_token: `${header}.${payload}.${sig}`,
      token_type: 'Bearer',
      expires_in: 300,
    });
  });

  app.get('/oidc/userinfo', (_req, res) => {
    res.json({
      sub: 'nexus-sub-oidc-1',
      email: 'oidc-user@example.com',
      email_verified: options.emailVerified,
      name: 'OIDC User',
    });
  });

  app.post('/oidc/revoke', (req, res) => {
    if (typeof req.body?.token === 'string') revokedTokens.push(req.body.token);
    res.status(200).json({ ok: true });
  });

  return {
    issuer,
    revokedTokens,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function createRegressionHarness() {
  const db = openSqliteDatabase(':memory:');
  const userRepo = new SqliteUserRepository(db);
  const sessionRepo = new SqliteSessionRepository(db);
  const workspaceRepo = new SqliteWorkspaceRepository(db);
  const coreRepo = new SqliteCoreRepository(db);
  const cloudMqtt = new CloudMqttManager({ allowLoopbackForTest: true });
  const coreRegistry = new RuangKitCoreRegistry({ coreRepo, cloudMqttBridge: cloudMqtt });
  await coreRegistry.init();

  const traceLogger = new TraceErrorLogger();
  const jwks = await JwksService.create(undefined);
  const authUseCases = new AuthUseCases(userRepo, sessionRepo, jwks);
  const workspaceUseCases = new WorkspaceUseCases(workspaceRepo, userRepo, coreRegistry, cloudMqtt);
  const testCores = new Map<string, { ownerId: string; client: IRuangKitCoreClient }>();
  const coreRegistryProxy = {
    getOwnerId: async (coreId: string) => testCores.get(coreId)?.ownerId ?? coreRegistry.getOwnerId(coreId),
    getClient: (coreId: string) => testCores.get(coreId)?.client ?? coreRegistry.getClient(coreId),
  };

  const app = express();
  app.use((req, _res, next) => {
    (req as { traceparent?: string }).traceparent = createTraceparent();
    next();
  });
  app.use(express.json());
  const server = http.createServer(app);
  const wsGateway = new WebSocketGateway(
    server,
    authUseCases,
    workspaceUseCases,
    traceLogger,
    ['http://127.0.0.1'],
    workspaceRepo
  );

  registerAuthRoutes(app, {
    auth: authUseCases,
    workspace: workspaceUseCases,
    webSocketGateway: wsGateway,
    publicBaseUrl: 'http://127.0.0.1',
    allowedOrigins: ['http://127.0.0.1'],
  });
  registerWorkspaceRoutes(app, {
    authenticateBearer: (token) => authUseCases.authenticateBearer(token),
    workspaceRepo,
    webSocketGateway: wsGateway,
    publicBaseUrl: 'http://127.0.0.1',
    allowedOrigins: ['http://127.0.0.1'],
  });
  registerCoreRoutes(app, {
    auth: authUseCases,
    coreRegistry: coreRegistryProxy as unknown as RuangKitCoreRegistry,
    workspaceRepo,
    traceLogger,
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    port: addr.port,
    app,
    authUseCases,
    workspaceUseCases,
    workspaceRepo,
    userRepo,
    coreRegistry,
    testCores,
    traceLogger,
    cloudMqtt,
    wsGateway,
    close: async () => {
      cloudMqtt.close();
      wsGateway.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

describe('Issue #46 Review Remediation Regressions', () => {
  it('completes OIDC Device Flow end-to-end and fails closed when email_verified is false', async () => {
    let fakeNow = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);
    const okOidc = await createMockOidcServer({ emailVerified: true });
    try {
      const oidcClient = new NexusOidcClient({ issuer: okOidc.issuer, clientId: 'ruangkit' });
      const mgr = new NexusDeviceManager(oidcClient);
      const started = await mgr.start('browser-secret-1');
      assert.equal(started.userCode, 'ABCD-1234');

      fakeNow += 10_000;
      const firstPoll = await mgr.poll(started.transactionId, 'browser-secret-1');
      assert.equal(firstPoll?.status, 'pending');

      fakeNow += 10_000;
      const secondPoll = await mgr.poll(started.transactionId, 'browser-secret-1');
      assert.equal(secondPoll?.status, 'complete');
      if (secondPoll?.status === 'complete') {
        assert.equal(secondPoll.identity.email, 'oidc-user@example.com');
        assert.equal(secondPoll.identity.sub, 'nexus-sub-oidc-1');
      }
      assert.deepEqual(okOidc.revokedTokens, ['nexus-refresh-tok', 'nexus-access-tok']);
    } finally {
      await okOidc.close();
    }

    const unverifiedOidc = await createMockOidcServer({ emailVerified: false });
    try {
      const oidcClient = new NexusOidcClient({ issuer: unverifiedOidc.issuer, clientId: 'ruangkit' });
      const mgr = new NexusDeviceManager(oidcClient);
      const started = await mgr.start('browser-secret-2');
      fakeNow += 10_000;
      await mgr.poll(started.transactionId, 'browser-secret-2'); // authorization_pending
      fakeNow += 10_000;
      await assert.rejects(() => mgr.poll(started.transactionId, 'browser-secret-2'), /not verified/i);
    } finally {
      nowSpy.mockRestore();
      await unverifiedOidc.close();
    }
  });

  it('grants collaborators Core DB/console access, keeps workspace:reset owner-only, and fails closed on unowned traces', async () => {
    const h = await createRegressionHarness();
    try {
      const alice = await h.authUseCases.signInWithNexusIdentity({
        issuer: 'https://masihawam.com/oidc',
        sub: 'sub-alice-2',
        email: 'alice2@example.com',
        name: 'Alice',
      });
      const bob = await h.authUseCases.signInWithNexusIdentity({
        issuer: 'https://masihawam.com/oidc',
        sub: 'sub-bob-2',
        email: 'bob2@example.com',
        name: 'Bob',
      });
      const charlie = await h.authUseCases.signInWithNexusIdentity({
        issuer: 'https://masihawam.com/oidc',
        sub: 'sub-charlie-2',
        email: 'charlie2@example.com',
        name: 'Charlie',
      });
      assert.ok(alice.ok && bob.ok && charlie.ok);
      if (!alice.ok || !bob.ok || !charlie.ok) return;

      await h.workspaceUseCases.getOrCreateWorkspace(alice.user.id);
      await h.workspaceUseCases.getOrCreateWorkspace(bob.user.id);

      // Stub Core client owned by Alice
      const stubCore = {
        id: 'core-alice-1',
        getStatus: () => ({ status: 'connected', transportMode: 'http', urlSet: true, tokenSet: true, tuyaLocalOnline: 0, zigbeeOnline: false }),
        getMqttStatus: () => ({ connected: false, brokerUrl: '', messageCount: 0 }),
        getTuyaStatus: () => ({ mode: 'local', localCount: 0, cloudCount: 0, cloudConfigured: false, cloudRegion: 'us', discoveredLan: [] }),
        getCoreKey: () => 'ck-alice-1',
        getUrlDisplay: () => 'http://127.0.0.1:4100',
        getTransportMode: () => 'http' as const,
        isUrlSet: () => true,
        isTokenSet: () => true,
        getCachedLogs: () => [],
        getZigbeePermitJoinSeconds: () => 0,
        inspectDatabase: async (table: string) => ({ table, rows: [{ id: 1 }] }),
        runConsoleCommand: async (command: string) => ({ ok: true, output: `ran:${command}` }),
      } as unknown as IRuangKitCoreClient;
      h.testCores.set('core-alice-1', { ownerId: alice.user.id, client: stubCore });

      // Invite & accept Bob
      const invRes = await fetch(`${h.baseUrl}/api/workspaces/${alice.user.id}/invitations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${alice.token}`,
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1',
        },
        body: JSON.stringify({ recipientEmail: 'bob2@example.com' }),
      });
      const { inviteToken } = (await invRes.json()) as { inviteToken: string };
      await fetch(`${h.baseUrl}/api/workspaces/invitations/accept`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bob.token}`,
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1',
        },
        body: JSON.stringify({ token: inviteToken }),
      });

      // Collaborator Bob CAN inspect Core DB and run console commands on Alice's workspace
      const dbRes = await fetch(`${h.baseUrl}/api/cores/core-alice-1/db`, {
        headers: { Authorization: `Bearer ${bob.token}`, 'X-Workspace-Id': alice.user.id },
      });
      assert.equal(dbRes.status, 200);

      const consoleRes = await fetch(`${h.baseUrl}/api/cores/core-alice-1/console`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bob.token}`,
          'X-Workspace-Id': alice.user.id,
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1',
        },
        body: JSON.stringify({ command: 'status' }),
      });
      assert.equal(consoleRes.status, 200);

      // Outsider Charlie CANNOT
      const charlieDb = await fetch(`${h.baseUrl}/api/cores/core-alice-1/db`, {
        headers: { Authorization: `Bearer ${charlie.token}`, 'X-Workspace-Id': alice.user.id },
      });
      assert.equal(charlieDb.status, 403);

      // Collaborator Bob CAN execute operational commands on Alice's workspace
      await h.workspaceUseCases.executeCommand(alice.user.id, 'thermostat:toggle', {}, createTraceparent(), bob.user.id);

      // workspace:reset is strictly owner-only
      await assert.rejects(
        () => h.workspaceUseCases.executeCommand(alice.user.id, 'workspace:reset', {}, createTraceparent(), bob.user.id),
        /owner/i
      );

      // Unowned trace fails closed
      const unownedTp = createTraceparent();
      const unownedEntry = h.traceLogger.record({
        status: 500,
        traceparent: unownedTp,
        source: 'http',
        location: '/api/boom',
        error: new Error('secret-db-err'),
      });
      const traceUnownedRes = await fetch(`${h.baseUrl}/api/admin/traces/${unownedEntry.traceId}`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      });
      assert.equal(traceUnownedRes.status, 404);

      // Owned trace succeeds for owner and fails for other users
      const ownedTp = createTraceparent();
      const ownedEntry = h.traceLogger.record({
        status: 500,
        traceparent: ownedTp,
        source: 'ws',
        location: '/ws#test',
        error: new Error('alice-err'),
        userId: alice.user.id,
        workspaceId: alice.user.id,
      });
      const traceAliceRes = await fetch(`${h.baseUrl}/api/admin/traces/${ownedEntry.traceId}`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      });
      assert.equal(traceAliceRes.status, 200);
      const traceBobRes = await fetch(`${h.baseUrl}/api/admin/traces/${ownedEntry.traceId}`, {
        headers: { Authorization: `Bearer ${bob.token}` },
      });
      assert.equal(traceBobRes.status, 404);
    } finally {
      await h.close();
    }
  });

  it('supports collaborator self-leave, WS + queued-command revocation, invitation rate limits, legacy binding, and per-workspace MQTT isolation', async () => {
    const h = await createRegressionHarness();
    try {
      const alice = await h.authUseCases.signInWithNexusIdentity({
        issuer: 'https://masihawam.com/oidc',
        sub: 'sub-alice-3',
        email: 'alice3@example.com',
        name: 'Alice',
      });
      const bob = await h.authUseCases.signInWithNexusIdentity({
        issuer: 'https://masihawam.com/oidc',
        sub: 'sub-bob-3',
        email: 'bob3@example.com',
        name: 'Bob',
      });
      assert.ok(alice.ok && bob.ok);
      if (!alice.ok || !bob.ok) return;

      await h.workspaceUseCases.getOrCreateWorkspace(alice.user.id);
      await h.workspaceUseCases.getOrCreateWorkspace(bob.user.id);

      const invRes = await fetch(`${h.baseUrl}/api/workspaces/${alice.user.id}/invitations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${alice.token}`,
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1',
        },
        body: JSON.stringify({ recipientEmail: 'bob3@example.com' }),
      });
      const { inviteToken } = (await invRes.json()) as { inviteToken: string };
      await fetch(`${h.baseUrl}/api/workspaces/invitations/accept`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bob.token}`,
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1',
        },
        body: JSON.stringify({ token: inviteToken }),
      });

      // Bob connects WebSocket and selects Alice's workspace
      const ws = new WebSocket(`ws://127.0.0.1:${h.port}/ws`, { headers: { Origin: 'http://127.0.0.1' } });
      await new Promise<void>((resolve, reject) => {
        ws.on('open', () => {
          ws.send(JSON.stringify({ type: 'auth', payload: { token: bob.token } }));
        });
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString()) as { type: string };
          if (msg.type === 'auth:ok') resolve();
        });
        ws.on('error', reject);
      });
      ws.send(
        JSON.stringify({
          id: 'sel-1',
          type: 'command',
          payload: { action: 'workspace:select', data: { workspaceId: alice.user.id } },
        })
      );
      await new Promise<void>((resolve) => setTimeout(resolve, 60));

      // Owner cannot self-leave (409)
      const ownerLeave = await fetch(`${h.baseUrl}/api/workspaces/${alice.user.id}/members/me`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${alice.token}`, Origin: 'http://127.0.0.1' },
      });
      assert.equal(ownerLeave.status, 409);

      // Queue a command behind an active workspace mutation, then self-leave before it executes
      let releaseBlocker!: () => void;
      const blocker = new Promise<void>((resolve) => {
        releaseBlocker = resolve;
      });
      const holdPromise = (
        h.workspaceUseCases as unknown as {
          runtime: { withUserMutation: (id: string, fn: () => Promise<void>) => Promise<void> };
        }
      ).runtime.withUserMutation(alice.user.id, () => blocker);
      const queuedCommand = h.workspaceUseCases.executeCommand(
        alice.user.id,
        'thermostat:toggle',
        {},
        createTraceparent(),
        bob.user.id
      );

      const wsClosed = new Promise<void>((resolve) => ws.on('close', () => resolve()));
      const bobLeave = await fetch(`${h.baseUrl}/api/workspaces/${alice.user.id}/members/me`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${bob.token}`, Origin: 'http://127.0.0.1' },
      });
      assert.equal(bobLeave.status, 200);
      await wsClosed;

      releaseBlocker();
      await holdPromise;
      await assert.rejects(() => queuedCommand, /revoked/i);

      // Invitation rate limiting (20/min; 1 already sent above -> 19 more succeed, 21st returns 429)
      let hit429 = false;
      for (let i = 0; i < 22; i += 1) {
        const r = await fetch(`${h.baseUrl}/api/workspaces/${alice.user.id}/invitations`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${alice.token}`,
            'Content-Type': 'application/json',
            Origin: 'http://127.0.0.1',
          },
          body: JSON.stringify({ recipientEmail: `collab-${i}@example.com` }),
        });
        if (r.status === 429) {
          hit429 = true;
          break;
        }
      }
      assert.equal(hit429, true);

      // Explicit operator mapping for legacy Nexus identities (userId + canonical issuer + dry-run)
      await h.userRepo.save({
        id: 'usr-legacy-op',
        name: 'Legacy Op',
        email: 'legacy-op@example.com',
        passwordHash: 'legacy-hash',
        role: 'Administrator',
      });
      const dryRunRes = await h.authUseCases.bindLegacyNexusIdentity({
        userId: 'usr-legacy-op',
        sub: 'sub-legacy-bound',
        dryRun: true,
      });
      assert.equal(dryRunRes.action, 'would_bind');
      assert.equal(dryRunRes.providerIss, CANONICAL_NEXUS_ISSUER);
      // Dry-run did not mutate DB
      assert.equal(await h.userRepo.findByIdentity(CANONICAL_NEXUS_ISSUER, 'sub-legacy-bound'), undefined);

      const boundRes = await h.authUseCases.bindLegacyNexusIdentity({
        userId: 'usr-legacy-op',
        sub: 'sub-legacy-bound',
      });
      assert.equal(boundRes.action, 'bound');
      const boundSignIn = await h.authUseCases.signInWithNexusIdentity({
        issuer: CANONICAL_NEXUS_ISSUER,
        sub: 'sub-legacy-bound',
        email: 'legacy-op@example.com',
        name: 'Legacy Op',
      });
      assert.equal(boundSignIn.ok, true);
      if (boundSignIn.ok) assert.equal(boundSignIn.user.id, 'usr-legacy-op');

      // Per-workspace MQTT runtime isolation (strict tenant scoping; no unscoped fallbacks)
      assert.equal(h.cloudMqtt.getStatus().status, 'unconfigured');
      assert.equal(h.cloudMqtt.getPersistedConfig(), undefined);
      await assert.rejects(
        () => h.cloudMqtt.configure({ brokerUrl: 'mqtt://127.0.0.1:18830' }),
        /Workspace ID/i
      );
      await assert.rejects(
        () => h.cloudMqtt.publishCoreCommand('shared-core-key', 'state:sync', {}, createTraceparent()),
        /Explicit workspaceId/i
      );

      await h.cloudMqtt.configure({
        ownerId: alice.user.id,
        brokerUrl: 'mqtt://127.0.0.1:18830',
        clientGroup: 'grp-alice',
        useSharedSub: true,
      });
      await h.cloudMqtt.configure({
        ownerId: bob.user.id,
        brokerUrl: 'mqtt://127.0.0.1:18831',
        clientGroup: 'grp-bob',
        useSharedSub: false,
      });
      // Unscoped still returns unconfigured; wrong workspace fails closed
      assert.equal(h.cloudMqtt.getStatus().status, 'unconfigured');
      assert.equal(h.cloudMqtt.getPersistedConfig(), undefined);
      await assert.rejects(
        () => h.cloudMqtt.publishCoreCommand('shared-core-key', 'state:sync', {}, createTraceparent(), 'usr-unknown'),
        /no configured Cloud MQTT/i
      );

      // Identical coreKey across two workspaces routes only to the matching workspaceId
      const wsAliceState = await h.workspaceUseCases.getOrCreateWorkspace(alice.user.id);
      const wsBobState = await h.workspaceUseCases.getOrCreateWorkspace(bob.user.id);
      assert.equal(wsAliceState.cloudMqtt.brokerUrl, 'mqtt://127.0.0.1:18830');
      assert.equal(wsBobState.cloudMqtt.brokerUrl, 'mqtt://127.0.0.1:18831');
      await h.workspaceUseCases.handleCloudMqttStatus(alice.user.id);
      await h.workspaceUseCases.handleCloudMqttStatus(bob.user.id);
      assert.equal(h.cloudMqtt.getStatus(alice.user.id).brokerUrl, 'mqtt://127.0.0.1:18830');
      assert.equal(h.cloudMqtt.getStatus(alice.user.id).clientGroup, 'grp-alice');
      assert.equal(h.cloudMqtt.getStatus(bob.user.id).brokerUrl, 'mqtt://127.0.0.1:18831');
      assert.equal(h.cloudMqtt.getStatus(bob.user.id).clientGroup, 'grp-bob');

      // Migration 006 registration & SQL contract
      assert.equal(ALL_MIGRATIONS.some((m) => m.version === 6 && m.name === 'nexus_sso_workspaces'), true);
      assert.match(migration006NexusSsoWorkspaces.sql, /CREATE TABLE IF NOT EXISTS user_identities/);
      assert.match(migration006NexusSsoWorkspaces.sql, /CREATE TABLE IF NOT EXISTS workspace_members/);
      assert.match(migration006NexusSsoWorkspaces.sql, /CREATE TABLE IF NOT EXISTS workspace_invitations/);
      assert.match(migration006NexusSsoWorkspaces.sql, /ALTER TABLE cloud_mqtt_config ADD PRIMARY KEY \(workspace_id\)/);
    } finally {
      await h.close();
    }
  });
});
