import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  buildDevOriginEnv,
  parseTryCloudflareHostname,
  writeTunnelStateAtomic,
} from './lib/dev-tunnel-url.mjs';

const TUNNEL_METRICS_URL = process.env.DEV_TUNNEL_METRICS_URL || 'http://cloudflared:2000/quicktunnel';
const TUNNEL_STATE_FILE = process.env.DEV_TUNNEL_STATE_FILE || '/runtime/tunnel-state.json';

let contractsWatcher = null;
let serverProc = null;
let shuttingDown = false;
let currentOrigin = '';
let currentHostname = '';
let restartQueued = false;

function buildInitialContracts() {
  execFileSync('npx', ['tsc', '-b', 'packages/contracts/tsconfig.json', '--pretty', 'false'], {
    stdio: 'inherit',
  });
}

function startContractsWatcher() {
  contractsWatcher = spawn(
    'npx',
    ['tsc', '-b', 'packages/contracts/tsconfig.json', '--watch', '--preserveWatchOutput', '--pretty', 'false'],
    { stdio: 'inherit' }
  );
  contractsWatcher.on('exit', (code) => {
    if (!shuttingDown) {
      console.error(`[dev-supervisor] contracts watcher exited (${code}); exiting for container restart`);
      shutdown(1);
    }
  });
}

function startAppServer() {
  if (shuttingDown) return;
  const originEnv = buildDevOriginEnv({
    tunnelOrigin: currentOrigin,
    tunnelHostname: currentHostname,
    existingAllowedOrigins: process.env.ALLOWED_ORIGINS || '',
    existingViteAllowedHosts: process.env.VITE_ALLOWED_HOSTS || 'localhost,127.0.0.1,[::1],app',
  });
  const env = {
    ...process.env,
    NODE_ENV: 'development',
    HOST: '0.0.0.0',
    PORT: process.env.PORT || '3000',
    PUBLIC_BASE_URL: originEnv.PUBLIC_BASE_URL || process.env.PUBLIC_BASE_URL || 'http://127.0.0.1:3000',
    ALLOWED_ORIGINS: originEnv.ALLOWED_ORIGINS,
    VITE_ALLOWED_HOSTS: originEnv.VITE_ALLOWED_HOSTS,
  };
  console.log(
    `[dev-supervisor] starting server (PUBLIC_BASE_URL=${env.PUBLIC_BASE_URL}, VITE_ALLOWED_HOSTS=${env.VITE_ALLOWED_HOSTS})`
  );
  serverProc = spawn(
    'npx',
    ['tsx', 'watch', '--clear-screen=false', '--ignore', 'apps/web/**', '--ignore', 'packages/contracts/src/**', 'scripts/dev-server.ts'],
    { stdio: 'inherit', env }
  );
  serverProc.on('exit', (code) => {
    serverProc = null;
    if (shuttingDown) return;
    if (restartQueued) {
      restartQueued = false;
      startAppServer();
      return;
    }
    console.error(`[dev-supervisor] app server exited (${code}); exiting for container restart`);
    shutdown(code || 1);
  });
}

function restartAppServerForOrigin() {
  if (!serverProc) {
    startAppServer();
    return;
  }
  restartQueued = true;
  serverProc.kill('SIGTERM');
}

async function pollTunnelEndpoint() {
  if (shuttingDown) return;
  try {
    const res = await fetch(TUNNEL_METRICS_URL, { signal: AbortSignal.timeout(2500) });
    if (res.ok) {
      const data = await res.json();
      const valid = parseTryCloudflareHostname(data?.hostname);
      if (valid && valid.origin !== currentOrigin) {
        currentOrigin = valid.origin;
        currentHostname = valid.hostname;
        writeTunnelStateAtomic(TUNNEL_STATE_FILE, {
          origin: valid.origin,
          hostname: valid.hostname,
          generation: crypto.randomUUID(),
          updatedAt: new Date().toISOString(),
        });
        console.log(`[dev-supervisor] synchronized Cloudflare Quick Tunnel origin: ${valid.origin}`);
        restartAppServerForOrigin();
      }
    }
  } catch {
    // cloudflared may still be starting or rotating; keep existing process alive and retry.
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    fs.rmSync(TUNNEL_STATE_FILE, { force: true });
  } catch {
    // ignore
  }
  if (serverProc) serverProc.kill('SIGTERM');
  if (contractsWatcher) contractsWatcher.kill('SIGTERM');
  setTimeout(() => process.exit(code), 300).unref();
}

process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));

try {
  fs.rmSync(TUNNEL_STATE_FILE, { force: true });
} catch {
  // ignore
}

buildInitialContracts();
startContractsWatcher();
startAppServer();
void pollTunnelEndpoint();
setInterval(() => {
  void pollTunnelEndpoint();
}, 4000).unref();
