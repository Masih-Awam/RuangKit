import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { GoogleAuth } from 'google-auth-library';

interface ServiceAccountKey {
  type?: string;
  client_email: string;
  private_key: string;
  project_id?: string;
}

const DEFAULT_BUCKET = 'ruangkit-private-backups';
const DEFAULT_OBJECT = 'ruangkit-cloud/ruangkit.db';
const SQLITE_HEADER = 'SQLite format 3\0';

function base64Url(input: unknown): string {
  return Buffer.from(JSON.stringify(input)).toString('base64url');
}

export class GcsSqliteSync {
  private readonly bucket: string;
  private readonly objectName: string;
  private readonly serviceAccountPath: string;
  private cachedToken: { token: string; expiresAtMs: number } | null = null;
  private lastSyncedSha256 = '';
  private lastSeenWalSignature = '';
  private remoteGeneration: string | null = null;
  private syncInFlight: Promise<boolean> | null = null;
  private syncRequestedAgain = false;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private readonly requestTimeoutMs: number;

  constructor(options: { bucket?: string; objectName?: string; workspaceRoot?: string; serviceAccountPath?: string; requestTimeoutMs?: number } = {}) {
    this.bucket = (options.bucket || process.env.GCS_SQLITE_BUCKET || DEFAULT_BUCKET).trim().replace(/^gs:\/\//i, '').replace(/\/+$/, '');
    this.objectName = (options.objectName || DEFAULT_OBJECT).trim().replace(/^\/+/, '');
    this.serviceAccountPath = options.serviceAccountPath || process.env.GOOGLE_APPLICATION_CREDENTIALS || '';
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
  }

  private async fetchWithTimeout(input: string | URL, init: RequestInit = {}): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('GCS request timed out')), this.requestTimeoutMs);
    try {
      return await fetch(input, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  getBucketName(): string { return this.bucket; }

  private findServiceAccount(): ServiceAccountKey | null {
    try {
      if (!this.serviceAccountPath) return null;
      const parsed = JSON.parse(fs.readFileSync(this.serviceAccountPath, 'utf8')) as Partial<ServiceAccountKey>;
      if (parsed.type === 'service_account' && parsed.client_email && parsed.private_key) {
        return { type: parsed.type, client_email: parsed.client_email, private_key: parsed.private_key, project_id: parsed.project_id };
      }
    } catch {
      // ignore fs errors
    }
    return null;
  }

  isConfigured(): boolean {
    return this.findServiceAccount() !== null || this.adcEnabled();
  }

  private adcEnabled(): boolean { return process.env.NODE_ENV === 'production' && process.env.GCS_USE_ADC !== 'false'; }

  private async getAccessToken(): Promise<string> {
    if (this.cachedToken && Date.now() < this.cachedToken.expiresAtMs - 60_000) {
      return this.cachedToken.token;
    }
    const sa = this.findServiceAccount();
    if (!sa) {
      if (this.adcEnabled()) {
        const token = await new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/devstorage.read_write'] }).getAccessToken();
        if (token) return token;
        throw new Error('Google ADC did not return an access token.');
      }
      throw new Error('No GCP service account JSON found for Cloud SQLite sync.');
    }
    const now = Math.floor(Date.now() / 1000);
    const header = base64Url({ alg: 'RS256', typ: 'JWT' });
    const claim = base64Url({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/devstorage.read_write',
      aud: 'https://oauth2.googleapis.com/token',
      exp: now + 3600,
      iat: now,
    });
    const unsigned = `${header}.${claim}`;
    const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key).toString('base64url');

    const resp = await this.fetchWithTimeout('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${unsigned}.${signature}`,
      }),
    });
    const data = (await resp.json()) as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
    if (!resp.ok || !data.access_token) {
      throw new Error(`GCS auth failed (${resp.status}): ${data.error_description || data.error || 'unknown'}`);
    }
    this.cachedToken = {
      token: data.access_token,
      expiresAtMs: Date.now() + (data.expires_in ?? 3600) * 1000,
    };
    return data.access_token;
  }

  async restoreIfMissing(dbPath: string): Promise<boolean> {
    if (dbPath === ':memory:' || !this.isConfigured()) {
      return false;
    }
    try {
      if (fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0) {
        return false;
      }
    } catch {
      // proceed to restore attempt
    }

    try {
      const token = await this.getAccessToken();
      const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(this.objectName)}?alt=media`;
      const resp = await this.fetchWithTimeout(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.status === 404) {
        this.remoteGeneration = '0';
        return false;
      }
      if (!resp.ok) {
        console.warn(`[GCS-SQLite] Restore skipped (HTTP ${resp.status})`);
        return false;
      }
      const bytes = Buffer.from(await resp.arrayBuffer());
      if (bytes.length < 100 || bytes.subarray(0, 16).toString('utf8') !== SQLITE_HEADER) {
        console.warn('[GCS-SQLite] Remote object is not a valid SQLite 3 database; skipping restore.');
        return false;
      }

      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      const tmpPath = `${dbPath}.restore-${crypto.randomBytes(4).toString('hex')}`;
      fs.writeFileSync(tmpPath, bytes, { mode: 0o600 });
      // A sidecar from the empty/corrupt local database must not be replayed against
      // the restored database after rename.
      fs.rmSync(`${dbPath}-wal`, { force: true });
      fs.rmSync(`${dbPath}-shm`, { force: true });
      fs.renameSync(tmpPath, dbPath);
      const generation = resp.headers.get('x-goog-generation');
      this.remoteGeneration = generation && /^\d+$/.test(generation) ? generation : null;
      this.lastSyncedSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      console.log(`[GCS-SQLite] Restored Cloud database (${bytes.length} bytes) from gs://${this.bucket}/${this.objectName}`);
      return true;
    } catch (err) {
      console.warn('[GCS-SQLite] Restore failed (starting fresh):', err instanceof Error ? err.message : err);
      return false;
    }
  }

  private getFileSignature(dbPath: string): string {
    const statPart = (p: string): string => {
      try {
        const st = fs.statSync(p);
        return `${st.size}:${Math.floor(st.mtimeMs)}`;
      } catch {
        return '0:0';
      }
    };
    return `${statPart(dbPath)}|${statPart(`${dbPath}-wal`)}`;
  }

  async syncNow(db: DatabaseSync, dbPath: string): Promise<boolean> {
    if (dbPath === ':memory:' || !this.isConfigured()) {
      return false;
    }
    if (this.syncInFlight) {
      this.syncRequestedAgain = true;
      return this.syncInFlight;
    }

    const task = (async () => {
      let changed = false;
      do {
        this.syncRequestedAgain = false;
        changed = (await this.performSync(db, dbPath)) || changed;
      } while (this.syncRequestedAgain);
      return changed;
    })();

    this.syncInFlight = task;
    try {
      const result = await task;
      if (this.syncInFlight === task) this.syncInFlight = null;
      if (this.syncRequestedAgain) {
        this.syncRequestedAgain = false;
        return (await this.syncNow(db, dbPath)) || result;
      }
      return result;
    } finally {
      if (this.syncInFlight === task) {
        this.syncInFlight = null;
      }
    }
  }

  private async performSync(db: DatabaseSync, dbPath: string): Promise<boolean> {
    const snapshotSignature = this.getFileSignature(dbPath);
    const secureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruangkit-cloud-snap-'));
    fs.chmodSync(secureDir, 0o700);
    const snapPath = path.join(secureDir, 'snapshot.db');
    try {
      const escapedSnap = snapPath.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escapedSnap}'`);
      fs.chmodSync(snapPath, 0o600);
      const bytes = fs.readFileSync(snapPath);
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      if (sha === this.lastSyncedSha256) {
        this.lastSeenWalSignature = snapshotSignature;
        return false;
      }

      const token = await this.getAccessToken();
      const generation = await this.getRemoteGeneration(token);
      const uploadUrl =
        `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(this.bucket)}/o` +
        `?uploadType=media&name=${encodeURIComponent(this.objectName)}` +
        `&ifGenerationMatch=${encodeURIComponent(generation)}`;
      const resp = await this.fetchWithTimeout(uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/x-sqlite3',
        },
        body: new Uint8Array(bytes),
      });
      if (!resp.ok) {
        if (resp.status === 412) this.remoteGeneration = null;
        throw new Error(`Upload failed (HTTP ${resp.status}): ${await resp.text()}`);
      }
      const responseGeneration = resp.headers.get('x-goog-generation') ||
        await resp.clone().json().then((body: unknown) => {
          if (!body || typeof body !== 'object' || !('generation' in body)) return null;
          const value = (body as { generation?: unknown }).generation;
          return typeof value === 'string' && /^\d+$/.test(value) ? value : null;
        }).catch(() => null);
      if (!responseGeneration || !/^\d+$/.test(responseGeneration)) {
        // The upload may have succeeded, but without its generation the next
        // conditional write cannot be safely based on a stale precondition.
        this.remoteGeneration = null;
        throw new Error('Upload response omitted the new GCS object generation.');
      }
      this.remoteGeneration = responseGeneration;
      this.lastSyncedSha256 = sha;
      this.lastSeenWalSignature = snapshotSignature;
      return true;
    } catch (err) {
      console.warn('[GCS-SQLite] Snapshot sync warning:', err instanceof Error ? err.message : err);
      return false;
    } finally {
      try {
        fs.rmSync(secureDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup
      }
    }
  }

  private async getRemoteGeneration(token: string): Promise<string> {
    if (this.remoteGeneration !== null) return this.remoteGeneration;
    const metadataUrl =
      `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.bucket)}/o/` +
      `${encodeURIComponent(this.objectName)}?fields=generation`;
    const response = await this.fetchWithTimeout(metadataUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (response.status === 404) {
      this.remoteGeneration = '0';
      return this.remoteGeneration;
    }
    if (!response.ok) {
      throw new Error(`GCS generation lookup failed (HTTP ${response.status}): ${await response.text()}`);
    }
    const metadata = await response.json() as { generation?: unknown };
    if (typeof metadata.generation !== 'string' || !/^\d+$/.test(metadata.generation)) {
      throw new Error('GCS generation lookup returned an invalid generation.');
    }
    this.remoteGeneration = metadata.generation;
    return this.remoteGeneration;
  }

  scheduleSync(db: DatabaseSync, dbPath: string, delayMs = 1500): void {
    if (dbPath === ':memory:' || !this.isConfigured()) return;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.syncNow(db, dbPath);
    }, delayMs);
  }

  startSyncLoop(db: DatabaseSync, dbPath: string, intervalMs = 5000): void {
    if (dbPath === ':memory:' || !this.isConfigured()) return;
    this.lastSeenWalSignature = this.getFileSignature(dbPath);
    if (!this.lastSyncedSha256) {
      void this.syncNow(db, dbPath);
    }
    this.pollTimer = setInterval(() => {
      const sig = this.getFileSignature(dbPath);
      if (sig !== this.lastSeenWalSignature) {
        this.lastSeenWalSignature = sig;
        void this.syncNow(db, dbPath);
      }
    }, intervalMs);
    this.pollTimer.unref?.();
  }

  async stopAndFlush(db: DatabaseSync, dbPath: string): Promise<void> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    await this.syncNow(db, dbPath);
  }
}
