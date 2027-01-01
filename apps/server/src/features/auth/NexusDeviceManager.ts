import crypto from 'node:crypto';
import type { NexusOidcClient, NexusVerifiedIdentity } from './NexusOidcClient.ts';

interface PendingPairing {
  id: string;
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  browserHash: string;
  expiresAtMs: number;
  intervalMs: number;
  nextPollAtMs: number;
  inFlight: boolean;
}

export type DeviceStartOutput = {
  transactionId: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresAt: string;
  expiresIn: number;
  intervalSeconds: number;
};

export type DevicePollOutput =
  | { status: 'pending'; retryAfterSeconds: number }
  | { status: 'denied' }
  | { status: 'expired' }
  | { status: 'complete'; identity: NexusVerifiedIdentity };

const MAX_PENDING_PAIRINGS = 1024;

function hashBrowserSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

function timingSafeHexMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export class NexusDeviceManager {
  private readonly pending = new Map<string, PendingPairing>();
  private readonly client: NexusOidcClient;

  constructor(client: NexusOidcClient) {
    this.client = client;
  }

  getClient(): NexusOidcClient {
    return this.client;
  }

  async start(browserSecret: string): Promise<DeviceStartOutput> {
    this.sweepExpired();
    if (this.pending.size >= MAX_PENDING_PAIRINGS) {
      const oldest = this.pending.keys().next().value;
      if (oldest) this.pending.delete(oldest);
    }
    const started = await this.client.startDeviceAuthorization();
    const now = Date.now();
    const id = `nxp-${crypto.randomBytes(16).toString('hex')}`;
    const expiresAtMs = now + started.expiresIn * 1000;
    const intervalMs = started.interval * 1000;
    this.pending.set(id, {
      id,
      deviceCode: started.deviceCode,
      userCode: started.userCode,
      verificationUri: started.verificationUri,
      verificationUriComplete: started.verificationUriComplete,
      browserHash: hashBrowserSecret(browserSecret),
      expiresAtMs,
      intervalMs,
      nextPollAtMs: now + intervalMs,
      inFlight: false,
    });
    return {
      transactionId: id,
      userCode: started.userCode,
      verificationUri: started.verificationUri,
      ...(started.verificationUriComplete ? { verificationUriComplete: started.verificationUriComplete } : {}),
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresIn: started.expiresIn,
      intervalSeconds: started.interval,
    };
  }

  async poll(transactionId: string, browserSecret: string): Promise<DevicePollOutput | null> {
    const entry = this.pending.get(transactionId);
    if (!entry) return null;
    if (!timingSafeHexMatch(entry.browserHash, hashBrowserSecret(browserSecret))) {
      return null;
    }
    const now = Date.now();
    if (now >= entry.expiresAtMs) {
      this.pending.delete(transactionId);
      return { status: 'expired' };
    }
    if (entry.inFlight || now < entry.nextPollAtMs) {
      return { status: 'pending', retryAfterSeconds: Math.max(1, Math.ceil((entry.nextPollAtMs - now) / 1000)) };
    }
    entry.inFlight = true;
    try {
      const result = await this.client.pollDeviceToken(entry.deviceCode);
      if (result.status === 'pending') {
        if (result.slowDown) entry.intervalMs = Math.min(30_000, entry.intervalMs + 5_000);
        entry.nextPollAtMs = Date.now() + entry.intervalMs;
        return { status: 'pending', retryAfterSeconds: Math.ceil(entry.intervalMs / 1000) };
      }
      this.pending.delete(transactionId);
      if (result.status === 'denied') return { status: 'denied' };
      if (result.status === 'expired') return { status: 'expired' };
      return { status: 'complete', identity: result.identity };
    } catch (err) {
      entry.nextPollAtMs = Date.now() + entry.intervalMs;
      throw err;
    } finally {
      entry.inFlight = false;
    }
  }

  cancel(transactionId: string, browserSecret: string): boolean {
    const entry = this.pending.get(transactionId);
    if (!entry) return false;
    if (!timingSafeHexMatch(entry.browserHash, hashBrowserSecret(browserSecret))) {
      return false;
    }
    return this.pending.delete(transactionId);
  }

  private sweepExpired(): void {
    const now = Date.now();
    for (const [id, entry] of this.pending) {
      if (now >= entry.expiresAtMs) this.pending.delete(id);
    }
  }
}
