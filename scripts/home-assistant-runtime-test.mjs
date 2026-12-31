#!/usr/bin/env node
// Real Home Assistant MQTT Discovery runtime integration test.
//
// Requires:
//   RUANGKIT_HOMEASSISTANT_IMAGE=<container image/id for Home Assistant>
//   RUANGKIT_MOSQUITTO_IMAGE=<container image/id for Eclipse Mosquitto 2.x>
//   RUANGKIT_CONTAINER_RUNTIME=podman (default) or docker
//   RUANGKIT_CORE_BIN=<built ruangkit-core binary> (default target/debug)
//
// Verifies authenticated Mosquitto + real Home Assistant native MQTT discovery:
// discovery entity creation, retained confirmed state mapping, HA JSON light
// service call -> Core command router -> local MQTT command, state round trip,
// and discovery disable removing the HA entity.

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
const homeAssistantImage = process.env.RUANGKIT_HOMEASSISTANT_IMAGE;
const containerRuntime = process.env.RUANGKIT_CONTAINER_RUNTIME || 'podman';
const volumeSuffix = containerRuntime === 'podman' ? ':Z' : '';

function randomSecret() {
  return crypto.randomBytes(18).toString('hex');
}

const haAdminPassword = randomSecret();
const brokerCredentials = {
  gateway: randomSecret(),
  ha: randomSecret(),
  local: randomSecret(),
};

function log(message) {
  process.stdout.write(`[ha-it] ${message}\n`);
}

function container(args) {
  const result = spawnSync(containerRuntime, args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${containerRuntime} ${args.slice(0, 4).join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return (result.stdout || '').trim();
}

function writeBrokerConfig(dir) {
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
    [
      'user gateway-user',
      'topic readwrite ruangkit/v1/gateways/#',
      'topic write homeassistant/+/+/+/config',
      'topic read homeassistant/status',
      '',
      'user ha-user',
      'topic read homeassistant/#',
      'topic write homeassistant/status',
      'topic read ruangkit/v1/gateways/#',
      'topic write ruangkit/v1/gateways/+/ha/+/+/set',
      '',
      'user local-user',
      'topic readwrite #',
      '',
    ].join('\n')
  );
  const users = [
    ['gateway-user', brokerCredentials.gateway],
    ['ha-user', brokerCredentials.ha],
    ['local-user', brokerCredentials.local],
  ];
  users.forEach(([user, pass], index) => {
    container([
      'run',
      '--rm',
      '--user',
      '1883:1883',
      '-v',
      `${dir}:/mosquitto/config${volumeSuffix}`,
      '--entrypoint',
      'mosquitto_passwd',
      brokerImage,
      '-b',
      ...(index === 0 ? ['-c'] : []),
      '/mosquitto/config/passwd',
      user,
      pass,
    ]);
  });
}

function writeHaConfig(dir) {
  fs.writeFileSync(
    path.join(dir, 'configuration.yaml'),
    [
      'homeassistant:',
      '  name: RuangKit Test',
      '  latitude: 0',
      '  longitude: 0',
      '  elevation: 0',
      '  unit_system: metric',
      '  time_zone: UTC',
      'http:',
      '  server_port: 8123',
      'frontend:',
      'onboarding:',
      'config:',
      'logger:',
      '  default: warning',
      '  logs:',
      '    homeassistant.components.mqtt: info',
      '',
    ].join('\n')
  );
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
  assert.ok(brokerImage, 'RUANGKIT_MOSQUITTO_IMAGE is required (pinned Eclipse Mosquitto 2.x podman image)');
  assert.ok(homeAssistantImage, 'RUANGKIT_HOMEASSISTANT_IMAGE is required (Home Assistant podman image)');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-ha-it-'));
  const brokerDir = path.join(tempDir, 'broker');
  const haDir = path.join(tempDir, 'ha');
  fs.mkdirSync(brokerDir, { recursive: true });
  fs.chmodSync(brokerDir, 0o777);
  fs.mkdirSync(haDir, { recursive: true });
  const suffix = `${process.pid}-${Date.now()}`;
  const network = `rk-ha-net-${suffix}`;
  const brokerName = `rk-ha-broker-${suffix}`;
  const haName = `rk-ha-home-${suffix}`;
  let core;
  const clients = [];
  try {
    container(['network', 'create', network]);
    const brokerPort = await freePort();
    const haPort = await freePort();
    writeBrokerConfig(brokerDir);
    writeHaConfig(haDir);
    container([
      'run',
      '-d',
      '--rm',
      '--user',
      '1883:1883',
      '--name',
      brokerName,
      '--network',
      network,
      '--network-alias',
      'rk-ha-broker',
      '-p',
      `127.0.0.1:${brokerPort}:1883`,
      '-v',
      `${brokerDir}:/mosquitto/config${volumeSuffix}`,
      brokerImage,
    ]);
    await waitForPort(brokerPort);
    log(`Mosquitto started on 127.0.0.1:${brokerPort} and ${brokerName} on ${network}`);

    const corePort = await freePort();
    const adminToken = `admin-token-${'a'.repeat(24)}`;
    const baseUrl = `http://127.0.0.1:${corePort}`;
    core = spawnCore(
      coreBin,
      {
        PORT: String(corePort),
        CORE_BIND_HOST: '127.0.0.1',
        CORE_AUTH_TOKEN: adminToken,
        CORE_DB_PATH: path.join(tempDir, 'core.db'),
        RUANGKIT_ENV_PATH: path.join(tempDir, '.env'),
        RUANGKIT_SECRET_KEY: Buffer.alloc(32, 13).toString('base64'),
      },
      tempDir
    );
    await waitUntil('Core health', async () => (await fetch(`${baseUrl}/health`)).ok, 45_000);
    const mqttConfig = await api(baseUrl, 'PUT', '/api/v1/integrations/mqtt', adminToken, {
      enabled: true,
      brokerUrl: `mqtt://127.0.0.1:${brokerPort}`,
      username: 'gateway-user',
      password: brokerCredentials.gateway,
    });
    assert.equal(mqttConfig.status, 200, JSON.stringify(mqttConfig.body));
    const localConfig = await api(baseUrl, 'POST', '/api/v1/mqtt/configure', adminToken, {
      brokerUrl: `mqtt://127.0.0.1:${brokerPort}`,
      username: 'local-user',
      password: brokerCredentials.local,
    });
    assert.equal(localConfig.status, 200, JSON.stringify(localConfig.body));
    await waitUntil(
      'northbound connected',
      async () =>
        (await api(baseUrl, 'GET', '/api/v1/integrations', adminToken)).body?.northboundMqtt?.status ===
        'connected',
      10_000
    );
    await waitUntil(
      'local MQTT connected',
      async () =>
        (await api(baseUrl, 'GET', '/api/v1/state', adminToken)).body?.mqttStatus?.status === 'connected',
      10_000
    );
    const haConfig = await api(
      baseUrl,
      'PUT',
      '/api/v1/integrations/home-assistant',
      adminToken,
      {
        enabled: true,
        discoveryPrefix: 'homeassistant',
        statusTopic: 'homeassistant/status',
      }
    );
    assert.equal(haConfig.status, 200, JSON.stringify(haConfig.body));
    assert.equal(haConfig.body.homeAssistant.enabled, true);
    const register = await api(baseUrl, 'POST', '/api/v1/admin/devices/generic-mqtt', adminToken, {
      nativeId: 'ha-lamp-1',
      name: 'Mosquitto Lamp',
      type: 'light',
      capabilities: [
        {
          id: 'power',
          kind: 'property',
          access: 'read_write',
          valueType: 'boolean',
          mapping: { stateTopic: 'devices/lamp/state', commandTopic: 'devices/lamp/set' },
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
          mapping: {
            stateTopic: 'devices/lamp/state',
            commandTopic: 'devices/lamp/set',
            valuePath: 'brightness',
          },
        },
      ],
    });
    assert.equal(register.status, 201, JSON.stringify(register.body));
    const deviceId = register.body.id;
    const local = await connectClient(brokerPort, 'local-user', brokerCredentials.local, 'ha-test-local');
    clients.push(local.client);
    await local.subscribe(['devices/lamp/set']);
    await local.publish('devices/lamp/state', { power: true, brightness: 80 });
    await sleep(700);
    log('Core published retained HA discovery + confirmed state');

    container([
      'run',
      '-d',
      '--rm',
      '--name',
      haName,
      '--network',
      network,
      '-p',
      `127.0.0.1:${haPort}:8123`,
      '-v',
      `${haDir}:/config${volumeSuffix}`,
      '-v',
      '/etc/localtime:/etc/localtime:ro',
      homeAssistantImage,
    ]);
    const haBase = `http://127.0.0.1:${haPort}`;
    await waitUntil(
      'Home Assistant onboarding API',
      async () => {
        const response = await fetch(`${haBase}/api/onboarding`);
        return response.status === 200;
      },
      120_000,
      500
    );
    log('Home Assistant booted and API reachable');
    const onboarding = await api(haBase, 'POST', '/api/onboarding/users', null, {
      client_id: `${haBase}/`,
      name: 'RK Admin',
      username: 'rkadmin',
      password: haAdminPassword,
      language: 'en',
    });
    assert.equal(onboarding.status, 200, JSON.stringify(onboarding.body));
    const authCode = onboarding.body.auth_code;
    assert.ok(authCode);
    const tokenResponse = await fetch(`${haBase}/auth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        client_id: `${haBase}/`,
      }),
    });
    assert.equal(tokenResponse.status, 200);
    const tokenBody = await tokenResponse.json();
    const haToken = tokenBody.access_token;
    assert.ok(haToken);

    const flow = await api(haBase, 'POST', '/api/config/config_entries/flow', haToken, {
      handler: 'mqtt',
    });
    assert.equal(flow.status, 200, `MQTT flow create failed: ${flow.text}`);
    const flowId = flow.body.flow_id;
    assert.ok(flowId, `Missing flow_id: ${flow.text}`);
    const flowResult = await api(
      haBase,
      'POST',
      `/api/config/config_entries/flow/${flowId}`,
      haToken,
      {
        broker: 'rk-ha-broker',
        port: 1883,
        protocol: '3.1.1',
        username: 'ha-user',
        password: brokerCredentials.ha,
        other_settings: {
          set_client_cert: false,
          set_ca_cert: 'off',
          transport: 'tcp',
        },
      }
    );
    assert.equal(flowResult.status, 200, `MQTT flow submit failed: ${flowResult.text}`);
    assert.equal(
      flowResult.body.type,
      'create_entry',
      `MQTT config entry not created: ${flowResult.text}`
    );
    log('Home Assistant MQTT integration configured via config flow');

    const entity = await waitUntil(
      'HA discovery entity',
      async () => {
        const states = await api(haBase, 'GET', '/api/states', haToken);
        if (states.status !== 200 || !Array.isArray(states.body)) return false;
        return states.body.find(
          (state) =>
            (state.entity_id.startsWith('light.') &&
              (state.entity_id.includes('mosquitto') ||
                String(state.attributes?.friendly_name || '').includes('Mosquitto'))) ||
            (state.entity_id.startsWith('light.') && state.attributes?.supported_color_modes)
        );
      },
      60_000,
      500
    );
    const entityId = entity.entity_id;
    assert.ok(entityId);
    const stateAfterDiscovery = await waitUntil(
      'HA retained state',
      async () => {
        const current = await api(haBase, 'GET', `/api/states/${entityId}`, haToken);
        if (
          current.status === 200 &&
          current.body.state === 'on' &&
          Number(current.body.attributes?.brightness) === 204
        ) {
          return current.body;
        }
        return false;
      },
      20_000,
      300
    );
    assert.equal(stateAfterDiscovery.attributes.brightness, 204);
    log(`HA discovered ${entityId} with canonical 80% mapped to HA brightness 204`);

    const localBefore = local.messages.length;
    const service = await api(haBase, 'POST', '/api/services/light/turn_on', haToken, {
      entity_id: entityId,
      brightness: 128,
    });
    assert.equal(service.status, 200, JSON.stringify(service.body));
    const commandMessage = await local.waitFor(
      (message) =>
        message.topic === 'devices/lamp/set' &&
        (() => {
          try {
            return JSON.parse(message.payload).brightness === 50;
          } catch {
            return false;
          }
        })(),
      10_000
    );
    assert.equal(JSON.parse(commandMessage.payload).brightness, 50);
    assert.ok(local.messages.length > localBefore);
    await local.publish('devices/lamp/state', { power: true, brightness: 50 });
    const finalState = await waitUntil(
      'HA state round trip',
      async () => {
        const current = await api(haBase, 'GET', `/api/states/${entityId}`, haToken);
        if (
          current.status === 200 &&
          current.body.state === 'on' &&
          Number(current.body.attributes?.brightness) === 128
        ) {
          return current.body;
        }
        return false;
      },
      20_000,
      300
    );
    assert.equal(finalState.attributes.brightness, 128);
    log(`HA service command round trip confirmed (HA brightness 128 <-> canonical 50%)`);

    const disable = await api(
      baseUrl,
      'PUT',
      '/api/v1/integrations/home-assistant',
      adminToken,
      { enabled: false }
    );
    assert.equal(disable.status, 200, JSON.stringify(disable.body));
    await waitUntil(
      'HA entity removal after discovery disable',
      async () => {
        const current = await api(haBase, 'GET', `/api/states/${entityId}`, haToken);
        return current.status === 404;
      },
      30_000,
      500
    );
    log('Disabling HA export cleared discovery and removed the HA entity');
    log('PASS: real Home Assistant MQTT discovery runtime integration');
  } catch (error) {
    if (core) log(`Core output:\n${core.__output()}`);
    try {
      const logs = spawnSync(containerRuntime, ['logs', haName], { encoding: 'utf8' });
      log(`HA status: ${container(['ps', '-a', '--filter', `name=${haName}`, '--format', '{{.Status}}'])}`);
      log(`HA logs:\n${(logs.stderr || logs.stdout || '').slice(-3000)}`);
    } catch {
      // ignore diagnostics failures
    }
    throw error;
  } finally {
    for (const client of clients) {
      try {
        client.end(true);
      } catch {
        // ignore
      }
    }
    if (core) await stopCore(core).catch(() => {});
    try {
      container(['rm', '-f', haName]);
    } catch {
      // ignore
    }
    try {
      container(['rm', '-f', brokerName]);
    } catch {
      // ignore
    }
    try {
      container(['network', 'rm', network]);
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // container-created files may not be removable
    }
  }
}

main().catch((error) => {
  console.error(`[ha-it] FAIL: ${error.stack || error}`);
  process.exit(1);
});
