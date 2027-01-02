import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import {
  buildDevOriginEnv,
  parseTryCloudflareHostname,
  removeTunnelState,
  writeTunnelStateAtomic,
} from './lib/dev-tunnel-url.mjs';

const TUNNEL_METRICS_URL = process.env.DEV_TUNNEL_METRICS_URL || 'http://cloudflared:2000/quicktunnel';
const TUNNEL_STATE_FILE = process.env.DEV_TUNNEL_STATE_FILE || '/runtime/tunnel-state.json';
const PORT = process.env.PORT || '3000';

let contractsWatcher = null;
let serverProc = null;
let shuttingDown = false;
let currentOrigin = '';
let currentHostname = '';
let currentGeneration = '';
let restartQueued = false;
let consecutiveTunnelErrors = 0;
let syncTimer = null;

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

function cancelPendingReadinessSync() {
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
}

function scheduleReadinessSync(expectedOrigin, expectedHostname, expectedGeneration, expectedProc) {
  cancelPendingReadinessSync();
  if (!expectedOrigin || shuttingDown) return;

  const attempt = async () => {
    syncTimer = null;
    if (shuttingDown || serverProc !== expectedProc || currentOrigin !== expectedOrigin) {
      return;
    }
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/ready`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok && serverProc === expectedProc && currentOrigin === expectedOrigin) {
        writeTunnelStateAtomic(TUNNEL_STATE_FILE, {
          origin: expectedOrigin,
          hostname: expectedHostname,
          generation: expectedGeneration,
          synchronized: true,
          updatedAt: new Date().toISOString(),
        });
        console.log(`[dev-supervisor] published synchronized Quick Tunnel origin: ${expectedOrigin}`);
        return;
      }
    } catch {
      // Server still booting; retry until ready or superseded.
    }
    syncTimer = setTimeout(() => {
      void attempt();
    }, 1000);
    syncTimer.unref();
  };

  syncTimer = setTimeout(() => {
    void attempt();
  }, 500);
  syncTimer.unref();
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
    PORT,
    PUBLIC_BASE_URL: originEnv.PUBLIC_BASE_URL || process.env.PUBLIC_BASE_URL || `http://127.0.0.1:${PORT}`,
    ALLOWED_ORIGINS: originEnv.ALLOWED_ORIGINS,
    VITE_ALLOWED_HOSTS: originEnv.VITE_ALLOWED_HOSTS,
  };
  console.log(
    `[dev-supervisor] starting server (PUBLIC_BASE_URL=${env.PUBLIC_BASE_URL}, VITE_ALLOWED_HOSTS=${env.VITE_ALLOWED_HOSTS})`
  );
  const proc = spawn(
    'npx',
    ['tsx', 'watch', '--clear-screen=false', '--ignore', 'apps/web/**', '--ignore', 'packages/contracts/src/**', 'scripts/dev-server.ts'],
    { stdio: 'inherit', env }
  );
  serverProc = proc;
  if (currentOrigin) {
    scheduleReadinessSync(currentOrigin, currentHostname, currentGeneration, proc);
  }
  proc.on('exit', (code) => {
    if (serverProc === proc) {
      serverProc = null;
    }
    cancelPendingReadinessSync();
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
  cancelPendingReadinessSync();
  removeTunnelState(TUNNEL_STATE_FILE);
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
      consecutiveTunnelErrors = 0;
      const data = await res.json();
      const valid = parseTryCloudflareHostname(data?.hostname);
      if (valid && valid.origin !== currentOrigin) {
        currentOrigin = valid.origin;
        currentHostname = valid.hostname;
        currentGeneration = crypto.randomUUID();
        console.log(`[dev-supervisor] detected Cloudflare Quick Tunnel origin: ${valid.origin}`);
        restartAppServerForOrigin();
      }
      return;
    }
    consecutiveTunnelErrors += 1;
  } catch {
    consecutiveTunnelErrors += 1;
  }

  if (consecutiveTunnelErrors >= 2 && currentOrigin) {
    console.warn('[dev-supervisor] Quick Tunnel metrics unavailable; clearing stale tunnel state');
    currentOrigin = '';
    currentHostname = '';
    currentGeneration = '';
    cancelPendingReadinessSync();
    removeTunnelState(TUNNEL_STATE_FILE);
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  cancelPendingReadinessSync();
  removeTunnelState(TUNNEL_STATE_FILE);
  if (serverProc) serverProc.kill('SIGTERM');
  if (contractsWatcher) contractsWatcher.kill('SIGTERM');
  setTimeout(() => process.exit(code), 300).unref();
}

process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));

removeTunnelState(TUNNEL_STATE_FILE);
buildInitialContracts();
startContractsWatcher();
startAppServer();
void pollTunnelEndpoint();
setInterval(() => {
  void pollTunnelEndpoint();
}, 4000).unref();
