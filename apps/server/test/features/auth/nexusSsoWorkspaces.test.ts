import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { describe, it } from 'vitest';
import { openSqliteDatabase } from '../../../src/infrastructure/SqliteDatabase.ts';
import {
  SqliteCloudMqttRepository,
  SqliteSessionRepository,
  SqliteUserRepository,
  SqliteWorkspaceRepository,
} from '../../../src/infrastructure/repositories.ts';
import { JwksService } from '../../../src/infrastructure/JwksService.ts';
import { AuthUseCases } from '../../../src/features/auth/AuthUseCases.ts';
import { registerAuthRoutes } from '../../../src/features/auth/authRoutes.ts';
import { registerWorkspaceRoutes } from '../../../src/features/workspace/workspaceRoutes.ts';
import { WorkspaceUseCases } from '../../../src/features/workspace/WorkspaceUseCases.ts';
import { RuangKitCoreRegistry } from '../../../src/infrastructure/RuangKitCoreRegistry.ts';
import { SqliteCoreRepository } from '../../../src/infrastructure/repositories.ts';
import { WebSocketGateway } from '../../../src/infrastructure/WebSocketGateway.ts';
import { TraceErrorLogger } from '../../../src/infrastructure/TraceErrorLogger.ts';

async function createTestHarness() {
  const db = openSqliteDatabase(':memory:');
  const userRepo = new SqliteUserRepository(db);
  const sessionRepo = new SqliteSessionRepository(db);
  const workspaceRepo = new SqliteWorkspaceRepository(db);
  const coreRepo = new SqliteCoreRepository(db);
  const cloudMqttRepo = new SqliteCloudMqttRepository(db);
  const coreRegistry = new RuangKitCoreRegistry({ coreRepo });
  await coreRegistry.init();

  const jwks = await JwksService.create(undefined);
  const authUseCases = new AuthUseCases(userRepo, sessionRepo, jwks);
  const workspaceUseCases = new WorkspaceUseCases(workspaceRepo, userRepo, coreRegistry);

  const app = express();
  app.use(express.json());
  const server = http.createServer(app);
  const wsGateway = new WebSocketGateway(
    server,
    authUseCases,
    workspaceUseCases,
    new TraceErrorLogger(),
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

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    authUseCases,
    workspaceUseCases,
    workspaceRepo,
    userRepo,
    cloudMqttRepo,
    close: async () => {
      wsGateway.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

describe('Nexus SSO and Invite-Based Isolated Workspaces (#46)', () => {
  it('retires password login/register with 410 and isolates two Nexus accounts with equal product capabilities', async () => {
    const h = await createTestHarness();
    try {
      const regRes = await fetch(`${h.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'A', email: 'a@example.com', password: 'password123' }),
      });
      assert.equal(regRes.status, 410);

      const loginRes = await fetch(`${h.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'a@example.com', password: 'password123' }),
      });
      assert.equal(loginRes.status, 410);

      // Sign in two unrelated Nexus accounts (both Member role, equal capabilities)
      const a = await h.authUseCases.signInWithNexusIdentity({
        issuer: 'https://masihawam.com/oidc',
        sub: 'sub-alice',
        email: 'alice@example.com',
        name: 'Alice',
      });
      const b = await h.authUseCases.signInWithNexusIdentity({
        issuer: 'https://masihawam.com/oidc',
        sub: 'sub-bob',
        email: 'bob@example.com',
        name: 'Bob',
      });
      assert.equal(a.ok, true);
      assert.equal(b.ok, true);
      if (!a.ok || !b.ok) return;

      // Both accounts can create their own workspaces and execute previously admin-only actions (e.g. device:toggle, core:sync)
      const wsA = await h.workspaceUseCases.getOrCreateWorkspace(a.user.id);
      const wsB = await h.workspaceUseCases.getOrCreateWorkspace(b.user.id);
      assert.equal(wsA.profile.email, 'alice@example.com');
      assert.equal(wsB.profile.email, 'bob@example.com');

      // Per-workspace cloud_mqtt_config isolation (no global id=1 collision)
      await h.cloudMqttRepo.save({
        ownerId: a.user.id,
        brokerUrl: 'mqtts://broker-a.example.com:8883',
        username: 'uA',
        password: 'pA',
        clientGroup: 'grp-a',
        useSharedSub: true,
        updatedAt: new Date().toISOString(),
      });
      await h.cloudMqttRepo.save({
        ownerId: b.user.id,
        brokerUrl: 'mqtts://broker-b.example.com:8883',
        username: 'uB',
        password: 'pB',
        clientGroup: 'grp-b',
        useSharedSub: true,
        updatedAt: new Date().toISOString(),
      });
      const cfgA = await h.cloudMqttRepo.get(a.user.id);
      const cfgB = await h.cloudMqttRepo.get(b.user.id);
      assert.equal(cfgA?.brokerUrl, 'mqtts://broker-a.example.com:8883');
      assert.equal(cfgB?.brokerUrl, 'mqtts://broker-b.example.com:8883');

      // Unlinked legacy email is never auto-linked by email alone
      await h.userRepo.save({
        id: 'usr-legacy',
        name: 'Legacy',
        email: 'legacy@example.com',
        passwordHash: 'hash',
        role: 'Administrator',
      });
      const legacyAttempt = await h.authUseCases.signInWithNexusIdentity({
        issuer: 'https://masihawam.com/oidc',
        sub: 'sub-spoof',
        email: 'legacy@example.com',
        name: 'Spoof',
      });
      assert.equal(legacyAttempt.ok, false);
      if (!legacyAttempt.ok) assert.equal(legacyAttempt.status, 409);

      // Alice invites Bob; Bob cannot access Alice's workspace before accepting
      const preCheck = await fetch(`${h.baseUrl}/api/workspaces/${a.user.id}/members`, {
        headers: { Authorization: `Bearer ${b.token}` },
      });
      assert.equal(preCheck.status, 403);

      const invRes = await fetch(`${h.baseUrl}/api/workspaces/${a.user.id}/invitations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${a.token}`,
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1',
        },
        body: JSON.stringify({ recipientEmail: 'bob@example.com' }),
      });
      const invBody = await invRes.text();
      assert.equal(invRes.status, 201, `Unexpected status ${invRes.status}: ${invBody}`);
      const { inviteToken } = JSON.parse(invBody) as { inviteToken: string };

      // Wrong recipient cannot accept
      const c = await h.authUseCases.signInWithNexusIdentity({
        issuer: 'https://masihawam.com/oidc',
        sub: 'sub-charlie',
        email: 'charlie@example.com',
        name: 'Charlie',
      });
      assert.equal(c.ok, true);
      if (!c.ok) return;
      const wrongAccept = await fetch(`${h.baseUrl}/api/workspaces/invitations/accept`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${c.token}`,
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1',
        },
        body: JSON.stringify({ token: inviteToken }),
      });
      assert.equal(wrongAccept.status, 400);

      // Bob accepts; single-use prevents replay
      const okAccept = await fetch(`${h.baseUrl}/api/workspaces/invitations/accept`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${b.token}`,
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1',
        },
        body: JSON.stringify({ token: inviteToken }),
      });
      assert.equal(okAccept.status, 200);

      const replayAccept = await fetch(`${h.baseUrl}/api/workspaces/invitations/accept`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${b.token}`,
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1',
        },
        body: JSON.stringify({ token: inviteToken }),
      });
      assert.equal(replayAccept.status, 400);

      // Bob can now view Alice's workspace members, but cannot create invitations (owner-only)
      const memberCheck = await fetch(`${h.baseUrl}/api/workspaces/${a.user.id}/members`, {
        headers: { Authorization: `Bearer ${b.token}` },
      });
      assert.equal(memberCheck.status, 200);
      const bobInviteAttempt = await fetch(`${h.baseUrl}/api/workspaces/${a.user.id}/invitations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${b.token}`,
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1',
        },
        body: JSON.stringify({ recipientEmail: 'charlie@example.com' }),
      });
      assert.equal(bobInviteAttempt.status, 403);

      // Alice removes Bob; Bob's access is immediately revoked
      const removeRes = await fetch(`${h.baseUrl}/api/workspaces/${a.user.id}/members/${b.user.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${a.token}`, Origin: 'http://127.0.0.1' },
      });
      assert.equal(removeRes.status, 200);

      const postRevoke = await fetch(`${h.baseUrl}/api/workspaces/${a.user.id}/members`, {
        headers: { Authorization: `Bearer ${b.token}` },
      });
      assert.equal(postRevoke.status, 403);
    } finally {
      await h.close();
    }
  });
});
