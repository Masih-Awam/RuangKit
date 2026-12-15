import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

interface ServiceAccountKey {
  type?: string;
  client_email: string;
  private_key: string;
  project_id?: string;
}

const DEFAULT_BUCKET = 'farismnrr-storage';
const DEFAULT_OBJECT = 'ruangkit-cloud/ruangkit.db';
const SKIP_SCAN_JSON = new Set(['package.json', 'package-lock.json', 'tsconfig.json', 'metadata.json']);
const SQLITE_HEADER = 'SQLite format 3\0';

function base64Url(input: unknown): string {
  return Buffer.from(JSON.stringify(input)).toString('base64url');
}

export class GcsSqliteSync {
  private readonly bucket: string;
  private readonly objectName: string;
  private readonly workspaceRoot: string;
  private cachedToken: { token: string; expiresAtMs: number } | null = null;
  private lastSyncedSha256 = '';
  private lastSeenWalSignature = '';
  private syncInFlight: Promise<boolean> | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: { bucket?: string; objectName?: string; workspaceRoot?: string } = {}) {
    this.bucket = (options.bucket || DEFAULT_BUCKET).trim().replace(/^gs:\/\//i, '').replace(/\/+$/, '');
    this.objectName = (options.objectName || DEFAULT_OBJECT).trim().replace(/^\/+/, '');
    this.workspaceRoot = path.resolve(options.workspaceRoot || process.cwd());
  }

  private findServiceAccount(): ServiceAccountKey | null {
    try {
      const entries = fs.readdirSync(this.workspaceRoot, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (!entry.name.endsWith('.json') || SKIP_SCAN_JSON.has(entry.name)) continue;
        const full = path.resolve(this.workspaceRoot, entry.name);
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as Partial<ServiceAccountKey>;
          if (parsed.type === 'service_account' && parsed.client_email && parsed.private_key) {
            return {
              type: parsed.type,
              client_email: parsed.client_email,
              private_key: parsed.private_key,
              project_id: parsed.project_id,
            };
          }
        } catch {
          // ignore non-service-account JSON
        }
      }
    } catch {
      // ignore fs errors
    }
    return null;
  }

  isConfigured(): boolean {
    return this.findServiceAccount() !== null;
  }

  private async getAccessToken(): Promise<string> {
    if (this.cachedToken && Date.now() < this.cachedToken.expiresAtMs - 60_000) {
      return this.cachedToken.token;
    }
    const sa = this.findServiceAccount();
    if (!sa) {
      throw new Error('No GCP service account JSON found for Cloud SQLite sync.');
    }
    const now = Math.floor(Date.now() / 1000);
    const header = base64Url({ alg: 'RS256', typ: 'JWT' });
    const claim = base64Url({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/devstorage.full_control',
      aud: 'https://oauth2.googleapis.com/token',
      exp: now + 3600,
      iat: now,
    });
    const unsigned = `${header}.${claim}`;
    const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key).toString('base64url');

    const resp = await fetch('https://oauth2.googleapis.com/token', {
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
      const resp = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.status === 404) {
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
      fs.renameSync(tmpPath, dbPath);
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
      return this.syncInFlight;
    }

    const task = (async () => {
      const snapPath = path.join(os.tmpdir(), `ruangkit-cloud-snap-${process.pid}-${Date.now()}.db`);
      try {
        const escapedSnap = snapPath.replace(/'/g, "''");
        db.exec(`VACUUM INTO '${escapedSnap}'`);
        const bytes = fs.readFileSync(snapPath);
        const sha = crypto.createHash('sha256').update(bytes).digest('hex');
        if (sha === this.lastSyncedSha256) {
          this.lastSeenWalSignature = this.getFileSignature(dbPath);
          return false;
        }

        const token = await this.getAccessToken();
        const uploadUrl =
          `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(this.bucket)}/o` +
          `?uploadType=media&name=${encodeURIComponent(this.objectName)}`;
        const resp = await fetch(uploadUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/x-sqlite3',
          },
          body: new Uint8Array(bytes),
        });
        if (!resp.ok) {
          throw new Error(`Upload failed (HTTP ${resp.status}): ${await resp.text()}`);
        }
        this.lastSyncedSha256 = sha;
        this.lastSeenWalSignature = this.getFileSignature(dbPath);
        return true;
      } catch (err) {
        console.warn('[GCS-SQLite] Snapshot sync warning:', err instanceof Error ? err.message : err);
        return false;
      } finally {
        try {
          fs.rmSync(snapPath, { force: true });
        } catch {
          // ignore cleanup
        }
      }
    })();

    this.syncInFlight = task;
    try {
      return await task;
    } finally {
      if (this.syncInFlight === task) {
        this.syncInFlight = null;
      }
    }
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
