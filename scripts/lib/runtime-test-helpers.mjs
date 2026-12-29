import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import mqtt from 'mqtt';

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

export function waitForPort(port, timeoutMs = 10_000) {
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

export async function waitUntil(label, fn, timeoutMs = 10_000, intervalMs = 100) {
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

export function connectClient(port, username, password, clientId) {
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

export async function api(baseUrl, method, route, token, body, headers = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body:
      body === undefined
        ? undefined
        : typeof body === 'string'
          ? body
          : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { text };
  }
  return { status: response.status, body: json, text };
}

export function spawnCore(coreBin, env, cwd) {
  const child = spawn(coreBin, [], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.__output = () => output;
  return child;
}

export async function stopCore(child) {
  if (!child) return null;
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

export function assertContains(actual, expected, label) {
  assert.ok(actual.includes(expected), `${label}: expected ${JSON.stringify(actual)} to include ${expected}`);
}
