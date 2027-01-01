import { execFileSync, spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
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

describe('Rust Core Local IR portable library CLI roundtrip', () => {
  let children: Array<ReturnType<typeof spawn>> = [];
  let dirs: string[] = [];
  afterEach(async () => {
    for (const proc of children) {
      if (proc.exitCode === null) {
        proc.kill('SIGTERM');
        await new Promise<void>((resolve) => proc.once('exit', () => resolve()));
      }
    }
    children = [];
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs = [];
  });

  async function bootCore(tempDir: string, name: string, token: string) {
    const port = await freePort();
    const envPath = path.join(tempDir, '.env');
    if (!fs.existsSync(envPath)) fs.writeFileSync(envPath, '', { mode: 0o600 });
    const proc = spawn(resolveVerifiedCoreBinary(), [], {
      cwd: coreRoot,
      env: {
        ...process.env,
        PORT: String(port),
        CORE_BIND_HOST: '127.0.0.1',
        CORE_AUTH_TOKEN: token,
        CORE_DB_PATH: path.join(tempDir, `${name}.db`),
        RUANGKIT_ENV_PATH: envPath,
        RUANGKIT_SECRET_KEY: Buffer.alloc(32, 12).toString('base64'),
      },
      stdio: 'ignore',
    });
    children.push(proc);
    const baseUrl = `http://127.0.0.1:${port}`;
    for (let attempt = 0; attempt < 600; attempt += 1) {
      if (proc.exitCode !== null) break;
      try {
        if ((await fetch(`${baseUrl}/health`)).ok) {
          return { proc, baseUrl, port, envPath, dbPath: path.join(tempDir, `${name}.db`) };
        }
      } catch { /* starting */ }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`${name} Core did not start`);
  }

  function seedLocalIr(dbPath: string, canonical: string, native: string, remoteId: string, codeId: string) {
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA busy_timeout = 5000;');
    const now = '2026-01-01T00:00:00.000Z';
    db.prepare("INSERT INTO devices(id,name,type,availability,revision,state_json,removed,created_at,updated_at) VALUES(?,'IR Device','light','unknown',0,'{}',0,?,?)")
      .run(canonical, now, now);
    db.prepare("INSERT INTO device_bindings(device_id,adapter,native_id,endpoint,priority,created_at) VALUES(?,'tuya_local',?,'',10,?)")
      .run(canonical, native, now);
    db.prepare("INSERT INTO tuya_local_devices(device_id,local_key,ip,version,name,dp_index,dp_code,dps_json,online,enabled,connection_state,updated_at,ir_profile) VALUES(?,'enc','192.168.10.50','3.3','IR Device',0,'','{}',1,1,'ready',?,'wifi_system_dp201_202_v1')")
      .run(native, now);
    db.prepare("INSERT INTO tuya_ir_remotes(id,device_id,name,created_at,updated_at) VALUES(?,?,'AC Rumah',?,?)")
      .run(remoteId, canonical, now, now);
    db.prepare("INSERT INTO tuya_ir_codes(id,remote_id,command_name,encoding_format,raw_code,head,profile,created_at,updated_at) VALUES(?,?,'Power','wifi_system_dp_base64_v1','AQIDBA==','head-pro','wifi_system_dp201_202_v1',?,?)")
      .run(codeId, remoteId, now, now);
    db.close();
  }

  function runCli(bin: string, core: { baseUrl: string; port: number; envPath: string; dbPath: string }, token: string, args: string[]) {
    return execFileSync(bin, args, {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        CORE_LOCAL_URL: core.baseUrl,
        CORE_AUTH_TOKEN: token,
        CORE_BIND_HOST: '127.0.0.1',
        CORE_PORT: String(core.port),
        CORE_DB_PATH: core.dbPath,
        RUANGKIT_ENV_PATH: core.envPath,
        CLOUD_MQTT_CORE_KEY: 'core_contract_cli_1234567890abcdef',
        LOCAL_MQTT_USER: 'ruangkit',
        LOCAL_MQTT_PASS: 'test-pass',
        RUANGKIT_SECRET_KEY: Buffer.alloc(32, 12).toString('base64'),
      },
    });
  }

  it('exports and imports through the real Core binary HTTP service and CLI file handling', async () => {
    const binary = resolveVerifiedCoreBinary();
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruangkit-ir-cli-'));
    dirs.push(baseDir);
    const sourceDir = path.join(baseDir, 'source');
    const targetDir = path.join(baseDir, 'target');
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.mkdirSync(targetDir, { recursive: true });
    const sourceToken = 'cli-source-token-0123456789abcdef';
    const targetToken = 'cli-target-token-0123456789abcdef';
    const source = await bootCore(sourceDir, 'source', sourceToken);
    const sourceCanonical = 'd_aaaaaaaaaaaaaaaaaaaaaaaa';
    seedLocalIr(source.dbPath, sourceCanonical, 'source-native-ir', 'irr_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'irc_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    const exportPath = path.join(baseDir, 'library.ruangkit-ir.json');
    const exportOut = runCli(binary, source, sourceToken, ['tuya', 'local', 'ir', 'export', sourceCanonical, '--output', exportPath]);
    expect(JSON.parse(exportOut)).toMatchObject({ ok: true, remoteCount: 1, commandCount: 1, rawWrittenToFile: true, rawPrintedToStdout: false });
    expect(exportOut).not.toContain('AQIDBA==');
    const exported = JSON.parse(fs.readFileSync(exportPath, 'utf8')) as { format: string; remotes: unknown[] };
    expect(exported.format).toBe('ruangkit-ir-library');
    expect(exported.remotes).toHaveLength(1);
    expect(fs.readFileSync(exportPath, 'utf8')).toContain('AQIDBA==');
    if (process.platform !== 'win32') expect(fs.statSync(exportPath).mode & 0o777).toBe(0o600);
    expect(() => runCli(binary, source, sourceToken, ['tuya', 'local', 'ir', 'export', sourceCanonical, '--output', exportPath])).toThrow();
    runCli(binary, source, sourceToken, ['tuya', 'local', 'ir', 'export', sourceCanonical, '--output', exportPath, '--force']);

    const target = await bootCore(targetDir, 'target', targetToken);
    const targetCanonical = 'd_bbbbbbbbbbbbbbbbbbbbbbbb';
    seedLocalIr(target.dbPath, targetCanonical, 'target-native-ir', 'irr_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'irc_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    // Remove seeded target library entries so import starts from a fresh library.
    const targetDb = new DatabaseSync(target.dbPath);
    targetDb.exec("DELETE FROM tuya_ir_codes; DELETE FROM tuya_ir_remotes;");
    targetDb.close();
    const previewOut = runCli(binary, target, targetToken, ['tuya', 'local', 'ir', 'import', targetCanonical, '--input', exportPath, '--dry-run']);
    expect(JSON.parse(previewOut)).toMatchObject({ ok: true, dryRun: true, createdRemotes: 1, createdCommands: 1, rawIncluded: false });
    expect(previewOut).not.toContain('AQIDBA==');
    const emptyList = await fetch(`${target.baseUrl}/api/v1/tuya/local/ir/remotes?deviceId=${targetCanonical}`, {
      headers: { authorization: `Bearer ${targetToken}` },
    });
    expect((await emptyList.json() as { remoteCount: number }).remoteCount).toBe(0);
    const importOut = runCli(binary, target, targetToken, ['tuya', 'local', 'ir', 'import', targetCanonical, '--input', exportPath]);
    expect(JSON.parse(importOut)).toMatchObject({ ok: true, dryRun: false, createdCommands: 1, rawIncluded: false, transmitted: false });
    expect(importOut).not.toContain('AQIDBA==');
    const targetExportPath = path.join(baseDir, 'target-library.ruangkit-ir.json');
    runCli(binary, target, targetToken, ['tuya', 'local', 'ir', 'export', targetCanonical, '--output', targetExportPath]);
    const targetExported = JSON.parse(fs.readFileSync(targetExportPath, 'utf8')) as { remotes: unknown[] };
    expect(targetExported.remotes).toEqual(exported.remotes);
    const targetList = await fetch(`${target.baseUrl}/api/v1/tuya/local/ir/remotes?deviceId=${targetCanonical}`, {
      headers: { authorization: `Bearer ${targetToken}` },
    });
    expect(targetList.status).toBe(200);
    const targetRemotes = await targetList.json() as { remotes: Array<{ id: string }> };
    expect(targetRemotes.remotes).toHaveLength(1);
    const targetCodes = await fetch(`${target.baseUrl}/api/v1/tuya/local/ir/remotes/${targetRemotes.remotes[0]!.id}/codes`, {
      headers: { authorization: `Bearer ${targetToken}` },
    });
    const targetCodesBody = await targetCodes.text();
    expect(targetCodesBody).not.toContain('AQIDBA==');
    // CLI cloud usage is a local read and works without credentials or vendor calls.
    const usageOut = runCli(binary, source, sourceToken, ['tuya', 'cloud', 'usage']);
    expect(JSON.parse(usageOut)).toMatchObject({ configured: false, manualOnly: true, localEstimate: true });
    // Saving Cloud credentials is offline; no implicit sync or vendor request.
    const secretFile = path.join(baseDir, 'tuya-secret.txt');
    fs.writeFileSync(secretFile, 'synthetic-cloud-secret', { mode: 0o600 });
    const configureOut = runCli(binary, source, sourceToken, [
      'tuya', 'cloud', 'configure', '--client-id', 'synthetic-client',
      '--client-secret-file', secretFile, '--region', 'sg', '--uid', 'synthetic-uid',
      '--daily-budget', '12', '--refresh-cooldown-seconds', '7',
    ]);
    expect(JSON.parse(configureOut)).toMatchObject({ ok: true, devices: [] });
    const configuredUsage = await fetch(`${source.baseUrl}/api/v1/tuya/cloud/usage`, {
      headers: { authorization: `Bearer ${sourceToken}` },
    });
    expect(configuredUsage.status).toBe(200);
    const configuredUsageBody = await configuredUsage.json() as Record<string, unknown>;
    expect(configuredUsageBody).toMatchObject({
      configured: true, manualOnly: true, refreshCooldownSeconds: 7,
      today: { attempts: 0, failures: 0, blocked: 0 },
      budget: { dailyLimit: 12, used: 0, remaining: 12, exhausted: false },
      lastRefreshAt: null,
    });
    const cachedStatus = await fetch(`${source.baseUrl}/api/v1/tuya/cloud/status`, {
      headers: { authorization: `Bearer ${sourceToken}` },
    });
    expect(cachedStatus.status).toBe(200);
    const statusBody = await cachedStatus.json() as Record<string, unknown>;
    expect(statusBody["requestUsage"]).toMatchObject({ localEstimate: true, today: { attempts: 0 } });
  }, 300_000);
});

