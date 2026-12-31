#!/usr/bin/env node
// Representative multi-device simulation for RuangKit Core:
// 5 generic MQTT devices, sustained local MQTT telemetry, a real broker
// outage/reconnect, REST responsiveness and Core RSS/CPU measurements.
//
// Requires podman/docker with RUANGKIT_MOSQUITTO_IMAGE and a built Core binary.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertValidCoreProvenance } from './lib/core-provenance.mjs';
import {
  api,
  connectClient,
  freePort,
  sleep,
  spawnCore,
  stopCore,
  waitForPort,
  waitUntil,
} from './lib/runtime-test-helpers.mjs';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const coreBin = process.env.RUANGKIT_CORE_BIN || path.join(repoRoot, 'ruangkit-core', 'target', 'debug', 'ruangkit-core');
const brokerImage = process.env.RUANGKIT_MOSQUITTO_IMAGE;
const runtime = process.env.RUANGKIT_CONTAINER_RUNTIME || 'podman';
const volumeSuffix = runtime === 'podman' ? ':Z' : '';

function randomSecret() {
  return crypto.randomBytes(18).toString('hex');
}

const brokerCredentials = {
  gateway: randomSecret(),
  local: randomSecret(),
};

function log(message) {
  process.stdout.write(`[resource-sim] ${message}\n`);
}

function container(args) {
  const result = spawnSync(runtime, args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${runtime} ${args.slice(0, 4).join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return (result.stdout || '').trim();
}

function setupBroker(dir) {
  fs.writeFileSync(
    path.join(dir, 'mosquitto.conf'),
    [
      'listener 1883 0.0.0.0',
      'per_listener_settings true',
      'allow_anonymous false',
      'password_file /mosquitto/config/passwd',
      'acl_file /mosquitto/config/acl',
      'persistence false',
      'log_dest stderr',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, 'acl'),
    ['user gateway-user', 'topic readwrite ruangkit/v1/gateways/#', '', 'user local-user', 'topic readwrite #', ''].join('\n')
  );
  [
    ['gateway-user', brokerCredentials.gateway],
    ['local-user', brokerCredentials.local],
  ].forEach(([user, pass], index) => {
    container([
      'run', '--rm',
      '--user', '1883:1883',
      '-v', `${dir}:/mosquitto/config${volumeSuffix}`,
      '--entrypoint', 'mosquitto_passwd',
      brokerImage,
      '-b', ...(index === 0 ? ['-c'] : []),
      '/mosquitto/config/passwd', user, pass,
    ]);
  });
}

function startBroker(name, dir, port) {
  container([
    'run', '-d', '--rm', '--user', '1883:1883', '--name', name,
    '-p', `127.0.0.1:${port}:1883`,
    '-v', `${dir}:/mosquitto/config${volumeSuffix}`,
    brokerImage,
  ]);
}

function procMetrics(pid) {
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const rssKb = Number(/VmRSS:\s+(\d+) kB/.exec(status)?.[1] ?? 0);
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ticks = Number(fields[11] ?? 0) + Number(fields[12] ?? 0);
    return { rssKb, cpuSeconds: ticks / 100 };
  } catch {
    return { rssKb: 0, cpuSeconds: 0 };
  }
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

async function main() {
  assert.ok(fs.existsSync(coreBin), `Core binary not found at ${coreBin}`);
  assertValidCoreProvenance(repoRoot, coreBin, {
    provenancePath: process.env.RUANGKIT_CORE_PROVENANCE?.trim() || undefined,
    expectedProfile: process.env.RUANGKIT_CORE_PROFILE?.trim() || 'debug',
    expectedFeatures: (process.env.RUANGKIT_CORE_FEATURES?.trim() || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  });
  assert.ok(brokerImage, 'RUANGKIT_MOSQUITTO_IMAGE is required');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-resource-sim-'));
  const brokerDir = path.join(tempDir, 'broker');
  fs.mkdirSync(brokerDir, { recursive: true });
  fs.chmodSync(brokerDir, 0o777);
  const suffix = `${process.pid}-${Date.now()}`;
  const brokerName = `rk-sim-broker-${suffix}`;
  const brokerPort = await freePort();
  const corePort = await freePort();
  let core;
  let local;
  try {
    setupBroker(brokerDir);
    startBroker(brokerName, brokerDir, brokerPort);
    await waitForPort(brokerPort);
    const adminToken = `admin-token-${'d'.repeat(24)}`;
    const baseUrl = `http://127.0.0.1:${corePort}`;
    core = spawnCore(
      coreBin,
      {
        PORT: String(corePort),
        CORE_BIND_HOST: '127.0.0.1',
        CORE_AUTH_TOKEN: adminToken,
        CORE_DB_PATH: path.join(tempDir, 'core.db'),
        RUANGKIT_ENV_PATH: path.join(tempDir, '.env'),
        RUANGKIT_SECRET_KEY: Buffer.alloc(32, 17).toString('base64'),
      },
      tempDir
    );
    await waitUntil('Core health', async () => (await fetch(`${baseUrl}/health`)).ok, 45_000);
    const north = await api(baseUrl, 'PUT', '/api/v1/integrations/mqtt', adminToken, {
      enabled: true,
      brokerUrl: `mqtt://127.0.0.1:${brokerPort}`,
      username: 'gateway-user',
      password: brokerCredentials.gateway,
    });
    assert.equal(north.status, 200, JSON.stringify(north.body));
    const localConfig = await api(baseUrl, 'POST', '/api/v1/mqtt/configure', adminToken, {
      brokerUrl: `mqtt://127.0.0.1:${brokerPort}`,
      username: 'local-user',
      password: brokerCredentials.local,
    });
    assert.equal(localConfig.status, 200, JSON.stringify(localConfig.body));
    await waitUntil('northbound connected', async () => (await api(baseUrl, 'GET', '/api/v1/integrations', adminToken)).body?.northboundMqtt?.status === 'connected', 20_000);
    await waitUntil('local MQTT connected', async () => (await api(baseUrl, 'GET', '/api/v1/state', adminToken)).body?.mqttStatus?.status === 'connected', 20_000);

    const deviceCount = 5;
    const deviceIds = [];
    for (let i = 0; i < deviceCount; i += 1) {
      const response = await api(baseUrl, 'POST', '/api/v1/admin/devices/generic-mqtt', adminToken, {
        nativeId: `sim-device-${i}`,
        name: `Sim Device ${i}`,
        type: 'sensor',
        capabilities: [
          {
            id: 'power',
            kind: 'property',
            access: 'read_write',
            valueType: 'boolean',
            mapping: { stateTopic: `sim/device/${i}/state`, commandTopic: `sim/device/${i}/set` },
          },
          {
            id: 'temperature',
            kind: 'property',
            access: 'read_only',
            valueType: 'number',
            unit: '°C',
            mapping: { stateTopic: `sim/device/${i}/state`, commandTopic: `sim/device/${i}/set`, valuePath: 'temperature' },
          },
          {
            id: 'brightness',
            kind: 'property',
            access: 'read_write',
            valueType: 'number',
            unit: '%',
            min: 0,
            max: 100,
            step: 1,
            mapping: { stateTopic: `sim/device/${i}/state`, commandTopic: `sim/device/${i}/set`, valuePath: 'brightness' },
          },
        ],
      });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      deviceIds.push(response.body.id);
    }
    local = await connectClient(brokerPort, 'local-user', brokerCredentials.local, 'sim-local');
    const metricsBefore = procMetrics(core.pid);
    const latencySamples = [];
    let sent = 0;
    let outage = false;
    let brokerRestarted = false;
    let lastStateError = 0;
    const pollStart = Date.now();
    const failures = [];
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        const started = Date.now();
        const response = await api(baseUrl, 'GET', `/api/v1/devices?limit=50`, adminToken).catch((error) => ({
          status: 0,
          body: { error: error.message },
        }));
        const elapsed = Date.now() - started;
        latencySamples.push({ elapsed, ok: response?.status === 200 });
        if (!response || response.status !== 200) {
          lastStateError += 1;
          failures.push({ status: response?.status, body: response?.body, elapsed });
        }
        await sleep(100);
      }
    })();
    const load = setInterval(() => {
      for (let i = 0; i < deviceCount; i += 1) {
        const payload = JSON.stringify({
          power: i % 2 === 0,
          temperature: 20 + (sent % 50) / 10,
          brightness: (sent + i) % 101,
        });
        local.client.publish(`sim/device/${i}/state`, payload, { qos: 0, retain: false });
        sent += 1;
      }
    }, 2000);
    await sleep(6000);
    log(`Stopping broker during load (sent=${sent})`);
    const outageStarted = Date.now();
    spawnSync(runtime, ['stop', '-t', '1', brokerName], { encoding: 'utf8' });
    spawnSync(runtime, ['rm', '-f', brokerName], { encoding: 'utf8' });
    outage = true;
    await waitUntil(
      'Core local MQTT disconnect detection',
      async () => (await api(baseUrl, 'GET', '/api/v1/state', adminToken)).body?.mqttStatus?.status !== 'connected',
      25_000,
      200
    );
    await waitUntil(
      'Core northbound disconnect detection',
      async () => (await api(baseUrl, 'GET', '/api/v1/integrations', adminToken)).body?.northboundMqtt?.status !== 'connected',
      25_000,
      200
    );
    const detectedMs = Date.now() - outageStarted;
    const outageLatencies = latencySamples.slice(-10).map((sample) => sample.elapsed);
    log(`Core detected broker outage after ${detectedMs}ms; REST samples during outage=${outageLatencies.join(',')}ms`);
    startBroker(brokerName, brokerDir, brokerPort);
    await waitForPort(brokerPort);
    await waitUntil(
      'local MQTT reconnect after broker restart',
      async () => (await api(baseUrl, 'GET', '/api/v1/state', adminToken)).body?.mqttStatus?.status === 'connected',
      25_000
    );
    await waitUntil(
      'northbound reconnect after broker restart',
      async () => (await api(baseUrl, 'GET', '/api/v1/integrations', adminToken)).body?.northboundMqtt?.status === 'connected',
      25_000
    );
    brokerRestarted = true;
    await sleep(1200);
    clearInterval(load);
    await sleep(400);
    sampling = false;
    await sampler;
    const wallSeconds = (Date.now() - pollStart) / 1000;
    const metricsAfter = procMetrics(core.pid);
    const latencies = latencySamples.map((sample) => sample.elapsed).sort((a, b) => a - b);
    assert.ok(latencySamples.every((sample) => sample.ok), `REST failed during simulation (errors=${lastStateError}) ${JSON.stringify(failures)}`);
    assert.ok(outage && brokerRestarted);
    const targetDevice = deviceIds[0];
    const beforeState = await api(baseUrl, 'GET', `/api/v1/devices/${targetDevice}/state`, adminToken);
    assert.equal(beforeState.status, 200);
    try {
      local.client.end(true);
    } catch {
      // old broker connection was dropped by the outage
    }
    local = await connectClient(brokerPort, 'local-user', brokerCredentials.local, 'sim-local-reconnected');
    let recovered = null;
    const recoveryDeadline = Date.now() + 20_000;
    while (Date.now() < recoveryDeadline) {
      await local.publish('sim/device/0/state', { power: true, temperature: 26.5, brightness: 77 });
      await sleep(500);
      const state = await api(baseUrl, 'GET', `/api/v1/devices/${targetDevice}/state`, adminToken);
      if (
        state.status === 200 &&
        state.body.state?.temperature === 26.5 &&
        state.body.state?.brightness === 77
      ) {
        recovered = state.body;
        break;
      }
    }
    if (!recovered) {
      const lastState = await api(baseUrl, 'GET', `/api/v1/devices/${targetDevice}/state`, adminToken);
      const integ = await api(baseUrl, 'GET', '/api/v1/integrations', adminToken);
      const st = await api(baseUrl, 'GET', '/api/v1/state', adminToken);
      log(`recovery diagnostics: local=${st.body?.mqttStatus?.status} north=${integ.body?.northboundMqtt?.status} state=${JSON.stringify(lastState.body)} localConnected=${local.client.connected} localMessages=${JSON.stringify(local.messages.slice(-3))}`);
    }
    assert.ok(recovered, 'state update after broker recovery was not observed');
    assert.ok(recovered.revision > beforeState.body.revision);
    const summary = {
      devices: deviceCount,
      capabilitiesPerDevice: 3,
      stateMessagesPublished: sent,
      durationSeconds: Number(wallSeconds.toFixed(2)),
      brokerOutageDetectionMs: detectedMs,
      brokerReconnectObserved: brokerRestarted,
      restSamples: latencySamples.length,
      restLatencyMs: {
        p50: percentile(latencies, 50),
        p95: percentile(latencies, 95),
        p99: percentile(latencies, 99),
        max: latencies[latencies.length - 1] ?? 0,
      },
      coreRssKb: metricsAfter.rssKb,
      coreRssDeltaKb: metricsAfter.rssKb - metricsBefore.rssKb,
      coreCpuSeconds: Number((metricsAfter.cpuSeconds - metricsBefore.cpuSeconds).toFixed(2)),
      cpuPercentOfOneCore: Number((((metricsAfter.cpuSeconds - metricsBefore.cpuSeconds) / wallSeconds) * 100).toFixed(1)),
      stateRecoveredAfterOutage: true,
      environment: {
        platform: `${os.platform()} ${os.release()} ${os.arch()}`,
        node: process.version,
        containerRuntime: runtime,
        brokerImage,
      },
    };
    log(JSON.stringify(summary, null, 2));
    log('PASS: multi-device resource and broker-outage simulation');
  } catch (error) {
    if (core) log(`Core output:\n${core.__output()}`);
    throw error;
  } finally {
    if (local) {
      try { local.client.end(true); } catch { /* ignore */ }
    }
    if (core) await stopCore(core).catch(() => {});
    spawnSync(runtime, ['rm', '-f', brokerName], { encoding: 'utf8' });
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((error) => {
  console.error(`[resource-sim] FAIL: ${error.stack || error}`);
  process.exit(1);
});
