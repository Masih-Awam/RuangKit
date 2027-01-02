import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildDevOriginEnv,
  parseSynchronizedTunnelState,
  parseTryCloudflareHostname,
  readTunnelState,
  removeTunnelState,
  writeTunnelStateAtomic,
} from '../lib/dev-tunnel-url.mjs';

describe('dev-tunnel-url', () => {
  it('accepts valid trycloudflare HTTPS origin or bare hostname and rejects malformed inputs', () => {
    assert.deepEqual(parseTryCloudflareHostname('https://alpha-beta-123.trycloudflare.com'), {
      hostname: 'alpha-beta-123.trycloudflare.com',
      origin: 'https://alpha-beta-123.trycloudflare.com',
    });
    assert.deepEqual(parseTryCloudflareHostname('alpha-beta.trycloudflare.com'), {
      hostname: 'alpha-beta.trycloudflare.com',
      origin: 'https://alpha-beta.trycloudflare.com',
    });

    for (const bad of [
      '',
      'http://alpha.trycloudflare.com',
      'https://*.trycloudflare.com',
      'https://user@alpha.trycloudflare.com',
      'https://alpha.trycloudflare.com:8443',
      'https://alpha.trycloudflare.com/path',
      'https://evil.example.com',
      'https://alpha.trycloudflare.com;rm -rf /',
    ]) {
      assert.equal(parseTryCloudflareHostname(bad), null, `expected null for ${bad}`);
    }
  });

  it('synchronizes PUBLIC_BASE_URL, ALLOWED_ORIGINS, and VITE_ALLOWED_HOSTS without wildcards or stale tunnel hosts', () => {
    const env = buildDevOriginEnv({
      tunnelOrigin: 'https://new-host-42.trycloudflare.com',
      tunnelHostname: 'new-host-42.trycloudflare.com',
      existingAllowedOrigins: 'https://old-host.trycloudflare.com,https://ruangkit.example.com,https://custom.local',
      existingViteAllowedHosts: 'localhost,old-host.trycloudflare.com',
    });
    assert.equal(env.PUBLIC_BASE_URL, 'https://new-host-42.trycloudflare.com');
    assert.equal(env.ALLOWED_ORIGINS, 'https://custom.local,https://new-host-42.trycloudflare.com');
    assert.equal(env.VITE_ALLOWED_HOSTS, 'localhost,127.0.0.1,[::1],app,new-host-42.trycloudflare.com');
  });

  it('writes and reads synchronized tunnel state atomically and rejects stale or unsynchronized state', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-tunnel-test-'));
    const file = path.join(dir, 'tunnel-state.json');
    writeTunnelStateAtomic(file, {
      origin: 'https://fresh-tunnel.trycloudflare.com',
      hostname: 'fresh-tunnel.trycloudflare.com',
      generation: 'gen-1',
      synchronized: true,
      updatedAt: '2027-01-02T07:00:00.000Z',
    });
    const read = readTunnelState(file);
    assert.equal(read?.origin, 'https://fresh-tunnel.trycloudflare.com');
    assert.equal(read?.generation, 'gen-1');
    assert.equal(read?.synchronized, true);

    assert.equal(
      parseSynchronizedTunnelState(JSON.stringify({ origin: 'https://fresh-tunnel.trycloudflare.com' })),
      null
    );
    assert.equal(
      parseSynchronizedTunnelState(
        JSON.stringify({ origin: 'https://fresh-tunnel.trycloudflare.com', synchronized: false })
      ),
      null
    );

    removeTunnelState(file);
    assert.equal(readTunnelState(file), null);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
