import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RuangKitCoreClient } from '../../src/infrastructure/RuangKitCoreClient.ts';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const coreRoot = path.join(repoRoot, 'ruangkit-core');


function resolveVerifiedCoreBinary(): string {
  const supplied = process.env.RUANGKIT_CORE_BIN?.trim();
  if (!supplied) {
    throw new Error(
      'RUANGKIT_CORE_BIN is required for the Core contract test. Run `npm test` (aggregate) or `npm run test:integration` (explicit verified prebuild), or pass a freshly built binary with its provenance manifest.'
    );
  }
  const binary = path.resolve(supplied);
  const provenance = process.env.RUANGKIT_CORE_PROVENANCE?.trim();
  const profile = process.env.RUANGKIT_CORE_PROFILE?.trim() || 'debug';
  const features = (process.env.RUANGKIT_CORE_FEATURES?.trim() || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const args = [
    'scripts/core-provenance.mjs',
    'verify',
    '--root',
    repoRoot,
    '--binary',
    binary,
    '--profile',
    profile,
  ];
  if (features.length > 0) args.push('--features', features.join(','));
  if (provenance) args.push('--provenance', path.resolve(provenance));
  try {
    execFileSync(process.execPath, args, { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' });
  } catch (error) {
    const stdout = String(error && typeof error === 'object' && 'stdout' in error ? error.stdout || '' : '');
    const stderr = String(error && typeof error === 'object' && 'stderr' in error ? error.stderr || '' : '');
    const detail = [stderr.trim(), stdout.trim()].filter(Boolean).join(' | ') || (error instanceof Error ? error.message : String(error));
    throw new Error(`RUANGKIT_CORE_BIN failed content-provenance verification: ${detail}`);
  }
  return binary;
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  return port;
}

describe('Node RuangKitCoreClient ↔ Rust binary contract', () => {
  let child: ReturnType<typeof spawn> | undefined;
  let tempDir: string | undefined;
  afterEach(async () => {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => child?.once('exit', () => resolve()));
    }
    child = undefined;
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  it('connects using existing Bearer, state and cloud broker configuration contracts', async () => {
    const coreBinary = resolveVerifiedCoreBinary();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruangkit-rust-contract-'));
    const port = await freePort();
    const token = 'contract-test-token-256-bit-randomness';
    child = spawn(coreBinary, [], {
      cwd: coreRoot,
      env: { ...process.env, PORT: String(port), CORE_BIND_HOST: '127.0.0.1', CORE_AUTH_TOKEN: token, CORE_DB_PATH: path.join(tempDir, 'core.db'), RUANGKIT_ENV_PATH: path.join(tempDir, '.env'), RUANGKIT_SECRET_KEY: Buffer.alloc(32, 11).toString('base64') },
      stdio: 'ignore',
    });
    const baseUrl = `http://127.0.0.1:${port}`;
    let ready = false;
    let startError: Error | undefined;
    child.on('error', (error) => { startError = error; });
    // Allow slow CI/container hosts extra time for the fresh binary to bind.
    for (let attempt = 0; attempt < 600; attempt += 1) {
      if (startError || child.exitCode !== null) break;
      try {
        const health = await fetch(`${baseUrl}/health`);
        if (health.ok) { ready = true; break; }
      } catch { /* service is still starting */ }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(startError).toBeUndefined();
    expect(ready).toBe(true);

    const unauthorized = await fetch(`${baseUrl}/api/v1/state`);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get('content-type')).toContain('application/problem+json');

    const client = new RuangKitCoreClient({ id: 'contract-core', name: 'Contract Core', allowLoopbackForTest: true });
    await client.configure({ url: baseUrl, token, coreKey: 'core_contract_1234567890abcdef123456' });
    const snapshot = await client.syncState();
    expect(snapshot.version).toBe('1.3.0');
    expect(snapshot.mqttStatus?.protocolVersion).toBe(5);
    expect(snapshot.tuyaCloudDevices).toEqual([]);
    const cloud = await client.configureCloudMqtt({ brokerUrl: 'mqtts://8.8.8.8:8883', coreKey: 'core_contract_1234567890abcdef123456' });
    expect(cloud.coreKey).toBe('core_contract_1234567890abcdef123456');
    expect((await client.syncState()).cloudMqttStatus?.brokerUrl).toBe('mqtts://8.8.8.8:8883');
    expect((await client.fetchLogs({ limit: 10 })).length).toBe(0);
    // Local IR routes through the real Core HTTP service: metadata list works,
    // and invalid canonical identity fails with typed Core problem metadata.
    const irList = await client.tuyaIrRequest<{ operations?: unknown[] }>(
      'GET',
      '/api/v1/tuya/local/ir/operations',
      undefined
    );
    expect(irList.status).toBe(200);
    expect(irList.data.operations).toEqual([]);
    await expect(
      client.tuyaIrRequest('POST', '/api/v1/tuya/local/ir/learn', {
        deviceId: 'native-not-canonical',
        remote: 'AC',
        command: 'Power',
      })
    ).rejects.toMatchObject({
      status: 400,
      slug: 'core-tuya-invalid-request',
      errorCode: 'TUYA_INVALID_REQUEST',
    });
    await expect(
      client.tuyaIrRequest('POST', '/api/v1/tuya/local/ir/learn', {
        deviceId: 'd_0123456789abcdef01234567',
        remote: 'AC',
        command: 'Power',
      })
    ).rejects.toMatchObject({
      status: 404,
      slug: 'core-tuya-device-not-found',
      errorCode: 'TUYA_DEVICE_NOT_FOUND',
    });
    expect((await client.inspectDatabase('cloud_mqtt_config')).rows[0]?.password).toBe('[REDACTED]');
    const invalidDiscovery = await fetch(`${baseUrl}/api/v1/tuya/discover`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ subnet: '8.8.8.0/24' }),
    });
    expect(invalidDiscovery.status).toBe(400);
    expect((await invalidDiscovery.json() as { ok?: boolean }).ok).toBe(false);
    const publishWithoutBroker = await fetch(`${baseUrl}/api/v1/mqtt/publish`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ topic: 'test/topic', payload: { value: 1 } }),
    });
    expect(publishWithoutBroker.status).toBe(502);
    expect((await publishWithoutBroker.json() as { ok?: boolean }).ok).toBe(false);
    client.disconnect();
  }, 300_000);
});
