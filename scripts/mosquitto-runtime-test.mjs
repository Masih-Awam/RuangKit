#!/usr/bin/env node
// Real end-to-end Mosquitto runtime test for RuangKit Core northbound MQTT.
//
// Requires either:
//   - RUANGKIT_MOSQUITTO_IMAGE=<image id/ref> with RUANGKIT_CONTAINER_RUNTIME (podman default or docker), or
//   - host `mosquitto` + `mosquitto_passwd` binaries on PATH.
// Also requires a built Core binary (default ruangkit-core/target/debug/ruangkit-core
// or RUANGKIT_CORE_BIN).
//
// Verifies: authenticated broker + ACL separation, retained inventory/state,
// local state observation -> northbound state, northbound set -> local command
// dispatch -> matching state observation -> confirmed ack, retained/expired/
// unauthorized/cross-core rejection, device removal retained cleanup, and
// graceful SIGTERM gateway offline publish.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import mqtt from 'mqtt';
import { assertValidCoreProvenance } from './lib/core-provenance.mjs';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const coreBin = process.env.RUANGKIT_CORE_BIN || path.join(repoRoot, 'ruangkit-core', 'target', 'debug', 'ruangkit-core');
const mosquittoImage = process.env.RUANGKIT_MOSQUITTO_IMAGE;
const containerRuntime = process.env.RUANGKIT_CONTAINER_RUNTIME || 'podman';
const volumeSuffix = containerRuntime === 'podman' ? ':Z' : '';

function randomSecret() {
  return crypto.randomBytes(18).toString('hex');
}

const brokerCredentials = {
  gateway: randomSecret(),
  controller: randomSecret(),
  observer: randomSecret(),
  local: randomSecret(),
};

function log(message) {
  process.stdout.write(`[mosquitto-it] ${message}\n`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function waitForPort(port, timeoutMs = 10_000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`port ${port} did not open within ${timeoutMs}ms`));
        } else {
          setTimeout(attempt, 100);
        }
      });
    };
    attempt();
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(label, fn, timeoutMs = 10_000, intervalMs = 100) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`${label} timed out${lastError ? `: ${lastError.message}` : ''}`);
}

function makeBrokerConfig(dir, port, passwordFile, aclFile) {
  fs.writeFileSync(
    path.join(dir, 'mosquitto.conf'),
    [
      `listener ${port} 0.0.0.0`,
      'per_listener_settings true',
      'allow_anonymous false',
      `password_file ${passwordFile}`,
      `acl_file ${aclFile}`,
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
      '',
      'user controller-user',
      'topic write ruangkit/v1/gateways/+/devices/+/set',
      'topic read ruangkit/v1/gateways/+/devices/+/ack',
      '',
      'user observer-user',
      'topic read ruangkit/v1/gateways/#',
      '',
      'user local-user',
      'topic readwrite #',
      '',
    ].join('\n')
  );
}

function makePasswordFileHost(dir) {
  const passwd = path.join(dir, 'passwd');
  const users = [
    ['gateway-user', brokerCredentials.gateway],
    ['controller-user', brokerCredentials.controller],
    ['observer-user', brokerCredentials.observer],
    ['local-user', brokerCredentials.local],
  ];
  users.forEach(([user, pass], index) => {
    const args = ['-b', ...(index === 0 ? ['-c'] : []), passwd, user, pass];
    const result = spawnSync('mosquitto_passwd', args, { encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`mosquitto_passwd failed: ${result.stderr || result.stdout}`);
    }
  });
  return passwd;
}

function makePasswordFileContainer(dir) {
  const passwd = path.join(dir, 'passwd');
  const users = [
    ['gateway-user', brokerCredentials.gateway],
    ['controller-user', brokerCredentials.controller],
    ['observer-user', brokerCredentials.observer],
    ['local-user', brokerCredentials.local],
  ];
  users.forEach(([user, pass], index) => {
    const args = [
      'run',
      '--rm',
      '--user',
      '1883:1883',
      '-v',
      `${dir}:/mosquitto/config${volumeSuffix}`,
      '--entrypoint',
      'mosquitto_passwd',
      mosquittoImage,
      '-b',
      ...(index === 0 ? ['-c'] : []),
      '/mosquitto/config/passwd',
      user,
      pass,
    ];
    const result = spawnSync(containerRuntime, args, { encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`${containerRuntime} mosquitto_passwd failed: ${result.stderr || result.stdout}`);
    }
  });
  return passwd;
}

async function startBroker(dir) {
  const port = await freePort();
  let mode;
  let brokerProcess;
  let containerName;
  if (mosquittoImage) {
    mode = containerRuntime;
    makePasswordFileContainer(dir);
    makeBrokerConfig(dir, 1883, '/mosquitto/config/passwd', '/mosquitto/config/acl');
    containerName = `rk-mosq-it-${process.pid}-${Date.now()}`;
    const result = spawnSync(
      containerRuntime,
      [
        'run',
        '-d',
        '--rm',
        '--user',
        '1883:1883',
        '--name',
        containerName,
        '-p',
        `127.0.0.1:${port}:1883`,
        '-v',
        `${dir}:/mosquitto/config${volumeSuffix}`,
        mosquittoImage,
      ],
      { encoding: 'utf8' }
    );
    if (result.status !== 0) {
      throw new Error(`${containerRuntime} run mosquitto failed: ${result.stderr || result.stdout}`);
    }
  } else {
    mode = 'host';
    if (spawnSync('mosquitto', ['-h'], { encoding: 'utf8' }).error) {
      throw new Error(
        'No Mosquitto available: set RUANGKIT_MOSQUITTO_IMAGE or install mosquitto + mosquitto_passwd on PATH.'
      );
    }
    makePasswordFileHost(dir);
    makeBrokerConfig(dir, port, path.join(dir, 'passwd'), path.join(dir, 'acl'));
    let stderr = '';
    brokerProcess = spawn('mosquitto', ['-c', path.join(dir, 'mosquitto.conf')], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    brokerProcess.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    brokerProcess.on('exit', (code) => {
      if (code && code !== 0) log(`mosquitto exited ${code}: ${stderr}`);
    });
  }
  await waitForPort(port);
  return {
    port,
    mode,
    containerName,
    brokerProcess,
    stop: async () => {
      if (containerName) {
        spawnSync(containerRuntime, ['rm', '-f', containerName], { encoding: 'utf8' });
      }
      if (brokerProcess && brokerProcess.exitCode === null) {
        brokerProcess.kill('SIGTERM');
      }
    },
  };
}

function connectClient(port, username, password, clientId) {
  return new Promise((resolve, reject) => {
    const client = mqtt.connect(`mqtt://127.0.0.1:${port}`, {
      clientId,
      username,
      password,
      reconnectPeriod: 0,
      connectTimeout: 5_000,
      clean: true,
      protocolVersion: 4,
    });
    const messages = [];
    const waiters = new Set();
    const onMessage = (topic, payload, packet) => {
      const item = { topic, payload: payload.toString(), retain: Boolean(packet.retain) };
      messages.push(item);
      for (const waiter of [...waiters]) {
        if (waiter.predicate(item)) {
          waiters.delete(waiter);
          clearTimeout(waiter.timer);
          waiter.resolve(item);
        }
      }
    };
    client.on('message', onMessage);
    client.__rkMessages = messages;
    client.once('connect', () => {
      const subscribe = (topics) =>
        new Promise((res, rej) => {
          client.subscribe(topics, { qos: 1 }, (error) => (error ? rej(error) : res()));
        });
      const waitFor = (predicate, timeoutMs = 8_000) => {
        const existing = messages.find(predicate);
        if (existing) return Promise.resolve(existing);
        return new Promise((res, rej) => {
          const waiter = {
            predicate,
            resolve: res,
            timer: setTimeout(() => {
              waiters.delete(waiter);
              rej(new Error('timed out waiting for MQTT message'));
            }, timeoutMs),
          };
          waiters.add(waiter);
        });
      };
      const publish = (topic, payload, options = {}) =>
        new Promise((res, rej) => {
          const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
          client.publish(topic, body, { qos: 1, retain: false, ...options }, (error) =>
            error ? rej(error) : res()
          );
        });
      resolve({ client, messages, subscribe, waitFor, publish });
    });
    client.once('error', (error) => reject(error));
  });
}

async function connectExpectRejected(port, username, password, clientId) {
  return new Promise((resolve) => {
    const client = mqtt.connect(`mqtt://127.0.0.1:${port}`, {
      clientId,
      username,
      password,
      reconnectPeriod: 0,
      connectTimeout: 3_000,
      clean: true,
      protocolVersion: 4,
    });
    const done = (rejected) => {
      clearTimeout(timer);
      client.end(true);
      resolve(rejected);
    };
    const timer = setTimeout(() => done(false), 3_000);
    client.once('connect', () => done(false));
    client.once('error', () => done(true));
    client.once('close', () => {
      if (!client.connected) done(true);
    });
  });
}

async function api(baseUrl, method, route, token, body) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { text };
  }
  return { status: response.status, body: json };
}

async function stopCore(child) {
  if (child.exitCode !== null) return child.exitCode;
  child.kill('SIGTERM');
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(null);
    }, 10_000);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

async function main() {
  assert.ok(fs.existsSync(coreBin), `Core binary not found at ${coreBin}; run cargo build --bin ruangkit-core first`);
  assertValidCoreProvenance(repoRoot, coreBin, {
    provenancePath: process.env.RUANGKIT_CORE_PROVENANCE?.trim() || undefined,
    expectedProfile: process.env.RUANGKIT_CORE_PROFILE?.trim() || 'debug',
    expectedFeatures: (process.env.RUANGKIT_CORE_FEATURES?.trim() || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-mosquitto-it-'));
  const brokerDir = path.join(tempDir, 'broker');
  fs.mkdirSync(brokerDir, { recursive: true });
  fs.chmodSync(brokerDir, 0o777);
  let broker;
  let core;
  const clients = [];
  let coreOutput = '';
  try {
    broker = await startBroker(brokerDir);
    log(`Mosquitto started on 127.0.0.1:${broker.port} (${broker.mode})`);

    const corePort = await freePort();
    const adminToken = `admin-token-${'a'.repeat(24)}`;
    const readToken = `read-token-${'b'.repeat(24)}`;
    const controlToken = `control-token-${'c'.repeat(24)}`;
    const baseUrl = `http://127.0.0.1:${corePort}`;
    core = spawn(coreBin, [], {
      cwd: tempDir,
      env: {
        ...process.env,
        PORT: String(corePort),
        CORE_BIND_HOST: '127.0.0.1',
        CORE_AUTH_TOKEN: adminToken,
        CORE_READ_TOKEN: readToken,
        CORE_CONTROL_TOKEN: controlToken,
        CORE_DB_PATH: path.join(tempDir, 'core.db'),
        RUANGKIT_ENV_PATH: path.join(tempDir, '.env'),
        RUANGKIT_SECRET_KEY: Buffer.alloc(32, 9).toString('base64'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    core.stdout.on('data', (chunk) => {
      coreOutput += chunk.toString();
    });
    core.stderr.on('data', (chunk) => {
      coreOutput += chunk.toString();
    });
    await waitUntil('Core health', async () => (await fetch(`${baseUrl}/health`)).ok, 45_000, 100);
    log('Core started with local SQLite');

    const setupMqtt = await api(baseUrl, 'PUT', '/api/v1/integrations/mqtt', adminToken, {
      enabled: true,
      brokerUrl: `mqtt://127.0.0.1:${broker.port}`,
      username: 'gateway-user',
      password: brokerCredentials.gateway,
    });
    assert.equal(setupMqtt.status, 200, JSON.stringify(setupMqtt.body));
    assert.equal(setupMqtt.body.northboundMqtt.usernameSet, true);
    assert.ok(!JSON.stringify(setupMqtt.body).includes(brokerCredentials.gateway));
    const localMqtt = await api(baseUrl, 'POST', '/api/v1/mqtt/configure', adminToken, {
      brokerUrl: `mqtt://127.0.0.1:${broker.port}`,
      username: 'local-user',
      password: brokerCredentials.local,
    });
    assert.equal(localMqtt.status, 200, JSON.stringify(localMqtt.body));
    await waitUntil(
      'northbound MQTT connected',
      async () => {
        const status = await api(baseUrl, 'GET', '/api/v1/integrations', adminToken);
        return status.body?.northboundMqtt?.status === 'connected';
      },
      10_000
    );
    await waitUntil(
      'local MQTT connected',
      async () => {
        const status = await api(baseUrl, 'GET', '/api/v1/state', adminToken);
        return status.body?.mqttStatus?.status === 'connected';
      },
      10_000
    );
    log('Authenticated northbound + local MQTT connections established');

    const observer = await connectClient(broker.port, 'observer-user', brokerCredentials.observer, 'test-observer');
    const controller = await connectClient(broker.port, 'controller-user', brokerCredentials.controller, 'test-controller');
    const local = await connectClient(broker.port, 'local-user', brokerCredentials.local, 'test-local');
    clients.push(observer.client, controller.client, local.client);
    await local.subscribe(['devices/lamp/set']);

    const register = await api(baseUrl, 'POST', '/api/v1/admin/devices/generic-mqtt', adminToken, {
      nativeId: 'mosquitto-lamp-1',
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
          mapping: { stateTopic: 'devices/lamp/state', commandTopic: 'devices/lamp/set', valuePath: 'brightness' },
        },
      ],
    });
    assert.equal(register.status, 201, JSON.stringify(register.body));
    const deviceId = register.body.id;
    assert.match(deviceId, /^d_[a-z0-9]{24}$/);
    const list = await api(baseUrl, 'GET', '/api/v1/devices', readToken);
    assert.equal(list.status, 200);
    const coreId = list.body.coreId;
    assert.match(coreId, /^c_[a-z0-9]{24}$/);
    const base = `ruangkit/v1/gateways/${coreId}`;
    log(`Registered device ${deviceId} under gateway ${base}`);

    await observer.subscribe([
      `${base}/availability`,
      `${base}/devices/+/info`,
      `${base}/devices/+/state`,
      `${base}/devices/+/availability`,
      `${base}/devices/+/ack`,
      `${base}/devices/+/removed`,
    ]);
    const infoMessage = await observer.waitFor(
      (message) => message.topic === `${base}/devices/${deviceId}/info` && message.retain
    );
    const info = JSON.parse(infoMessage.payload);
    assert.equal(info.id, deviceId);
    assert.equal(info.coreId, coreId);
    assert.equal(info.adapter, 'generic_mqtt');
    assert.ok(!infoMessage.payload.includes(brokerCredentials.local));

    await local.publish('devices/lamp/state', { power: true, brightness: 80 });
    const stateMessage = await observer.waitFor((message) => {
      if (message.topic !== `${base}/devices/${deviceId}/state`) return false;
      try {
        const payload = JSON.parse(message.payload);
        return payload.state?.power === true && payload.state?.brightness === 80;
      } catch {
        return false;
      }
    });
    const state = JSON.parse(stateMessage.payload);
    assert.equal(state.availability, 'online');
    assert.equal(state.revision >= 1, true);
    assert.ok(state.observedAt);
    await observer.waitFor(
      (message) =>
        message.topic === `${base}/devices/${deviceId}/availability` && message.payload === 'online'
    );
    log('Local state observation propagated to retained northbound state');

    const ackPromise = observer.waitFor((message) => {
      if (message.topic !== `${base}/devices/${deviceId}/ack`) return false;
      try {
        const ack = JSON.parse(message.payload);
        return ack.requestId === 'moq-cmd-1' && ack.status === 'confirmed';
      } catch {
        return false;
      }
    });
    log('Publishing northbound command');
    await controller.publish(`${base}/devices/${deviceId}/set`, {
      requestId: 'moq-cmd-1',
      capability: 'brightness',
      value: 55,
    });
    log('Waiting for local command dispatch');
    const commandMessage = await local.waitFor(
      (message) =>
        message.topic === 'devices/lamp/set' &&
        (() => {
          try {
            return JSON.parse(message.payload).brightness === 55;
          } catch {
            return false;
          }
        })()
    );
    assert.equal(JSON.parse(commandMessage.payload).brightness, 55);
    log('Command dispatched locally; publishing matching observed state');
    await local.publish('devices/lamp/state', { power: true, brightness: 55 });
    log('Waiting for terminal confirmed ack');
    const ackMessage = await ackPromise;
    const finalAck = JSON.parse(ackMessage.payload);
    assert.equal(finalAck.deviceId, deviceId);
    assert.match(finalAck.commandId, /^cmd_[a-z0-9]+$/);
    const commandStatus = await api(baseUrl, 'GET', `/api/v1/commands/${finalAck.commandId}`, adminToken);
    assert.equal(commandStatus.status, 200);
    assert.equal(commandStatus.body.status, 'confirmed');
    assert.equal(commandStatus.body.value, 55);
    log('Northbound command dispatched to local MQTT and confirmed from observed state');

    const localBeforeRejections = local.messages.length;
    // MQTT 3.1.1 clears the RETAIN flag on live forwarded messages, so the
    // retained-replay rejection is exercised with a retained message on a
    // nonexistent device topic followed by a worker reconnect (subscription).
    const replayDevice = 'd_0123456789abcdef01234567';
    const replayTopic = `${base}/devices/${replayDevice}/set`;
    const replayRequest = 'moq-retained-replay';
    await controller.publish(replayTopic, '', { retain: true });
    await controller.publish(
      replayTopic,
      { requestId: replayRequest, capability: 'power', value: false },
      { retain: true }
    );
    await sleep(300);
    const replayAckPromise = observer.waitFor((message) => {
      if (!message.topic.startsWith(`${base}/devices/${replayDevice}/ack`)) return false;
      try {
        const ack = JSON.parse(message.payload);
        return (
          ack.requestId === replayRequest &&
          ack.status === 'failed' &&
          /Retained/.test(ack.error || '')
        );
      } catch {
        return false;
      }
    });
    const restart = await api(baseUrl, 'PUT', '/api/v1/integrations/mqtt', adminToken, {
      enabled: true,
      brokerUrl: `mqtt://127.0.0.1:${broker.port}`,
    });
    assert.equal(restart.status, 200, JSON.stringify(restart.body));
    const replayAck = await replayAckPromise;
    assert.equal(JSON.parse(replayAck.payload).status, 'failed');
    assert.match(JSON.parse(replayAck.payload).error, /Retained/);
    await controller.publish(replayTopic, '', { retain: true });

    await controller.publish(`${base}/devices/${deviceId}/set`, {
      requestId: 'moq-expired',
      capability: 'power',
      value: true,
      expiresAt: '2000-01-01T00:00:00Z',
    });
    const expiredAck = await observer.waitFor((message) => {
      if (message.topic !== `${base}/devices/${deviceId}/ack`) return false;
      try {
        const ack = JSON.parse(message.payload);
        return ack.requestId === 'moq-expired' && ack.status === 'failed';
      } catch {
        return false;
      }
    });
    assert.equal(JSON.parse(expiredAck.payload).status, 'failed');
    assert.match(JSON.parse(expiredAck.payload).error, /expired/i);

    const unauthorized = await connectClient(broker.port, 'observer-user', brokerCredentials.observer, 'test-unauth');
    clients.push(unauthorized.client);
    await Promise.race([
      unauthorized
        .publish(`${base}/devices/${deviceId}/set`, {
          requestId: 'moq-unauth',
          capability: 'power',
          value: true,
        })
        .catch(() => {}),
      sleep(500),
    ]);
    await controller.publish(
      `ruangkit/v1/gateways/c_ffffffffffffffffffffffff/devices/${deviceId}/set`,
      { requestId: 'moq-cross', capability: 'power', value: true }
    );
    await sleep(600);
    assert.equal(local.messages.length, localBeforeRejections, 'unauthorized/cross-core commands must not dispatch');
    assert.equal(
      observer.messages.some((message) => {
        if (!message.topic.endsWith('/ack')) return false;
        try {
          const ack = JSON.parse(message.payload);
          return ack.requestId === 'moq-unauth' || ack.requestId === 'moq-cross';
        } catch {
          return false;
        }
      }),
      false
    );
    const readScopeDenied = await api(baseUrl, 'POST', `/api/v1/devices/${deviceId}/command`, readToken, {
      requestId: 'moq-read-deny',
      capability: 'power',
      value: true,
    });
    assert.equal(readScopeDenied.status, 403);
    const wrongPasswordRejected = await connectExpectRejected(
      broker.port,
      'gateway-user',
      'wrong-password',
      'test-wrong-pass'
    );
    assert.equal(wrongPasswordRejected, true);
    log('Retained replay, expiry, ACL/scope authorization and cross-core injection rejected');

    const removedPromise = observer.waitFor(
      (message) => message.topic === `${base}/devices/${deviceId}/removed`
    );
    const removed = await api(baseUrl, 'DELETE', `/api/v1/devices/${deviceId}`, adminToken);
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    await removedPromise;
    const afterDelete = await api(baseUrl, 'GET', `/api/v1/devices/${deviceId}`, readToken);
    assert.equal(afterDelete.status, 404);
    await sleep(400);
    const freshObserver = await connectClient(broker.port, 'observer-user', brokerCredentials.observer, 'test-observer2');
    clients.push(freshObserver.client);
    await freshObserver.subscribe([
      `${base}/devices/${deviceId}/info`,
      `${base}/devices/${deviceId}/state`,
      `${base}/devices/${deviceId}/availability`,
    ]);
    await sleep(600);
    assert.equal(
      freshObserver.messages.some((message) => message.payload.length > 0),
      false,
      'removed device retained topics must be cleared'
    );
    log('Removed device retained topics cleared');

    await observer.subscribe([`${base}/availability`]);
    const online = await observer.waitFor(
      (message) => message.topic === `${base}/availability` && message.payload === 'online' && message.retain
    );
    assert.equal(online.payload, 'online');
    const exitCode = await stopCore(core);
    core = undefined;
    assert.equal(exitCode, 0, `Core graceful shutdown exit code ${exitCode}\n${coreOutput}`);
    const offlineObserver = await connectClient(broker.port, 'observer-user', brokerCredentials.observer, 'test-offline');
    clients.push(offlineObserver.client);
    await offlineObserver.subscribe([`${base}/availability`]);
    const offline = await offlineObserver.waitFor(
      (message) => message.topic === `${base}/availability` && message.payload === 'offline' && message.retain
    );
    assert.equal(offline.payload, 'offline');
    log('Graceful SIGTERM published retained offline availability with exit code 0');
    log('PASS: authenticated Mosquitto runtime integration');
  } catch (error) {
    if (coreOutput) log(`Core output:\n${coreOutput}`);
    for (const [index, client] of clients.entries()) {
      log(`client ${index} messages: ${JSON.stringify(client.__rkMessages?.slice(-12) ?? [])}`);
    }
    throw error;
  } finally {
    for (const client of clients) {
      try {
        client.end(true);
      } catch {
        // ignore cleanup errors
      }
    }
    if (core) await stopCore(core).catch(() => {});
    if (broker) await broker.stop().catch(() => {});
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Container-created files may remain root-owned in rootless mapping; ignore cleanup.
    }
  }
}

main().catch((error) => {
  console.error(`[mosquitto-it] FAIL: ${error.stack || error}`);
  process.exit(1);
});
