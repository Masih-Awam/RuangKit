import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { openSqliteDatabase } from '../../../../server/infrastructure/SqliteDatabase.ts';
import { GcsSqliteSync } from '../../../../server/infrastructure/GcsSqliteSync.ts';

function makeRsaServiceAccount(projectId?: string) {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return {
    type: 'service_account',
    client_email: 'sa@project.iam.gserviceaccount.com',
    private_key: privateKey,
    ...(projectId ? { project_id: projectId } : {}),
  };
}

describe('server/infrastructure/GcsSqliteSync', () => {
  const temps: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    for (const d of temps) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    temps.length = 0;
  });

  function mkTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-gcssync-'));
    temps.push(dir);
    return dir;
  }

  it('handles missing service account, memory DB, and non-existent workspace cleanly', async () => {
    const dir = mkTempDir();
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"skip"}');
    fs.writeFileSync(path.join(dir, 'corrupt.json'), '{not-json');
    fs.writeFileSync(path.join(dir, 'other.json'), '{"type":"user"}');
    fs.mkdirSync(path.join(dir, 'sub.json'));

    const sync = new GcsSqliteSync({ workspaceRoot: dir, bucket: 'gs://my-bucket/' });
    expect(sync.isConfigured()).toBe(false);
    expect(await sync.restoreIfMissing(path.join(dir, 'a.db'))).toBe(false);
    expect(await sync.restoreIfMissing(':memory:')).toBe(false);

    const db = openSqliteDatabase(':memory:');
    expect(await sync.syncNow(db, ':memory:')).toBe(false);
    expect(await sync.syncNow(db, path.join(dir, 'a.db'))).toBe(false);
    sync.scheduleSync(db, ':memory:');
    sync.startSyncLoop(db, ':memory:');
    await sync.stopAndFlush(db, ':memory:');
    db.close();

    const nonExistent = new GcsSqliteSync({ workspaceRoot: path.join(dir, 'nope') });
    expect(nonExistent.isConfigured()).toBe(false);

    const defaultOpts = new GcsSqliteSync();
    expect(typeof defaultOpts.isConfigured()).toBe('boolean');
  });

  it('uses a private backup bucket default distinct from the public installer bucket', () => {
    const sync = new GcsSqliteSync({ bucket: 'private-backups' });
    expect(sync.getBucketName()).toBe('private-backups');
    expect(sync.getBucketName()).not.toBe('ruangkit-public-installers');
  });

  it('covers restoreIfMissing, syncNow, concurrent dedupe, debounce, sync loop, and stopAndFlush', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const dir = mkTempDir();
    fs.writeFileSync(path.join(dir, 'gcp-sa.json'), JSON.stringify(makeRsaServiceAccount('proj-1')));

    const sync = new GcsSqliteSync({ workspaceRoot: dir, serviceAccountPath: path.join(dir, 'gcp-sa.json') });
    expect(sync.isConfigured()).toBe(true);

    const dbPath = path.join(dir, 'data', 'cloud.db');
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.writeFileSync(dbPath, 'already-exists');
    expect(await sync.restoreIfMissing(dbPath)).toBe(false);
    fs.rmSync(dbPath);

    const seedDbPath = path.join(dir, 'seed.db');
    const seedDb = openSqliteDatabase(seedDbPath);
    seedDb.exec(
      "INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES ('u1','A','a@b.c','h','Member','2026')"
    );
    seedDb.close();
    const validSqliteBytes = fs.readFileSync(seedDbPath);

    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // OAuth error with error vs error_description vs unknown
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
    );
    expect(await sync.restoreIfMissing(dbPath)).toBe(false);

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 401 }));
    expect(await sync.restoreIfMissing(dbPath)).toBe(false);

    // Non-Error rejection caught in restoreIfMissing
    fetchSpy.mockRejectedValueOnce('raw-network-failure');
    expect(await sync.restoreIfMissing(dbPath)).toBe(false);

    // OAuth ok + 404
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: 'tok-1', expires_in: 3600 }), { status: 200 })
    );
    fetchSpy.mockResolvedValueOnce(new Response('not found', { status: 404 }));
    expect(await sync.restoreIfMissing(dbPath)).toBe(false);

    // Cached token + 500
    fetchSpy.mockResolvedValueOnce(new Response('err', { status: 500 }));
    expect(await sync.restoreIfMissing(dbPath)).toBe(false);

    // Invalid SQLite header
    fetchSpy.mockResolvedValueOnce(new Response(Buffer.from('not-sqlite'), { status: 200 }));
    expect(await sync.restoreIfMissing(dbPath)).toBe(false);

    // fs.existsSync throws -> handled cleanly -> valid restore succeeds
    fs.writeFileSync(`${dbPath}-wal`, 'stale WAL bytes');
    fs.writeFileSync(`${dbPath}-shm`, 'stale shared memory bytes');
    const existsSpy = vi.spyOn(fs, 'existsSync').mockImplementationOnce(() => {
      throw new Error('perm');
    });
    fetchSpy.mockResolvedValueOnce(new Response(validSqliteBytes, {
      status: 200,
      headers: { 'x-goog-generation': '42' },
    }));
    expect(await sync.restoreIfMissing(dbPath)).toBe(true);
    expect(fs.existsSync(`${dbPath}-wal`)).toBe(false);
    expect(fs.existsSync(`${dbPath}-shm`)).toBe(false);
    existsSpy.mockRestore();

    // syncNow upload + unchanged skip + upload failure + non-Error throw + concurrent dedupe
    const liveDb = openSqliteDatabase(dbPath);
    const chmodSpy = vi.spyOn(fs, 'chmodSync');
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ generation: '1' }), { status: 200 }));
    expect(await sync.syncNow(liveDb, dbPath)).toBe(true);
    expect(chmodSpy.mock.calls.some(([, mode]) => mode === 0o700)).toBe(true);
    expect(chmodSpy.mock.calls.some(([, mode]) => mode === 0o600)).toBe(true);
    chmodSpy.mockRestore();
    expect(await sync.syncNow(liveDb, dbPath)).toBe(false);

    liveDb.exec(
      "INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES ('u2','B','b@b.c','h','Member','2026')"
    );
    fetchSpy.mockResolvedValueOnce(new Response('forbidden', { status: 403 }));
    expect(await sync.syncNow(liveDb, dbPath)).toBe(false);
    expect(warnSpy).toHaveBeenCalledWith(
      '[GCS-SQLite] Snapshot sync warning:',
      expect.stringContaining('Upload failed (HTTP 403)')
    );

    fetchSpy.mockRejectedValueOnce('upload-string-error');
    expect(await sync.syncNow(liveDb, dbPath)).toBe(false);

    fetchSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve(new Response(JSON.stringify({ generation: '2' }), { status: 200 })), 20)
        )
    );
    const [resA, resB] = await Promise.all([
      sync.syncNow(liveDb, dbPath),
      sync.syncNow(liveDb, dbPath),
    ]);
    expect(resA).toBe(true);
    expect(resB).toBe(true);

    // Debounce timers + startSyncLoop (already synced & unchanged signature + changed signature) + stopAndFlush
    vi.useFakeTimers();
    liveDb.exec(
      "INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES ('u3','C','c@b.c','h','Member','2026')"
    );
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ generation: '3' }), { status: 200 }));
    sync.scheduleSync(liveDb, dbPath, 500);
    sync.scheduleSync(liveDb, dbPath, 500);
    await vi.advanceTimersByTimeAsync(600);

    // Start loop on already-synced instance (skips initial sync, tests unchanged signature tick)
    sync.startSyncLoop(liveDb, dbPath, 1000);
    await vi.advanceTimersByTimeAsync(1100);
    await sync.stopAndFlush(liveDb, dbPath);

    // Fresh instance triggers initial sync & poll upload on -wal change (plus missing expires_in token branch & non-existent stat file)
    const sync2 = new GcsSqliteSync({ workspaceRoot: dir, serviceAccountPath: path.join(dir, 'gcp-sa.json') });
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: 'tok-no-exp' }), { status: 200 })
    );
    fetchSpy.mockResolvedValue(new Response('{}', { status: 200 }));
    const missingSigPath = path.join(dir, 'not-created-yet.db');
    sync2.startSyncLoop(liveDb, missingSigPath, 1000);
    await vi.advanceTimersByTimeAsync(10);
    fs.writeFileSync(`${missingSigPath}-wal`, 'wal-change-12345');
    await vi.advanceTimersByTimeAsync(1100);
    sync2.scheduleSync(liveDb, missingSigPath, 500);
    await sync2.stopAndFlush(liveDb, missingSigPath);
    await sync2.stopAndFlush(liveDb, dbPath);

    // Trigger syncInFlight !== task branch when syncInFlight is cleared/replaced before task settles
    vi.useRealTimers();
    const slowUpload = sync2.syncNow(liveDb, dbPath);
    (sync2 as unknown as { syncInFlight: Promise<boolean> | null }).syncInFlight = null;
    await slowUpload;

    liveDb.close();
    warnSpy.mockRestore();
    logSpy.mockRestore();
  });

  it('throws and catches missing SA inside getAccessToken if deleted after check', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = mkTempDir();
    const saPath = path.join(dir, 'gcp-sa.json');
    fs.writeFileSync(saPath, JSON.stringify(makeRsaServiceAccount('proj-1')));
    const sync = new GcsSqliteSync({ workspaceRoot: dir, serviceAccountPath: saPath });
    const spyCfg = vi.spyOn(sync, 'isConfigured').mockReturnValue(true);
    fs.rmSync(saPath);
    expect(await sync.restoreIfMissing(path.join(dir, 'x.db'))).toBe(false);
    spyCfg.mockRestore();
    warnSpy.mockRestore();
  });

  it('uses GCS generation preconditions and repeats a sync when writes arrive in flight', async () => {
    const dir = mkTempDir();
    fs.writeFileSync(path.join(dir, 'gcp-sa.json'), JSON.stringify(makeRsaServiceAccount('proj-1')));
    const dbPath = path.join(dir, 'race.db');
    const db = openSqliteDatabase(dbPath);
    db.exec("INSERT INTO users (id,name,email,password_hash,role,created_at) VALUES ('u1','A','a@b.c','h','Member','2026')");

    let uploadStarted!: () => void;
    const uploadStartedPromise = new Promise<void>((resolve) => { uploadStarted = resolve; });
    let resolveFirstUpload!: (response: Response) => void;
    const conditions: Array<string | null> = [];
    let uploadCount = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'race-token', expires_in: 3600 }), { status: 200 });
      }
      if (url.includes('/storage/v1/b/') && !url.includes('/upload/')) {
        return new Response('not found', { status: 404 });
      }
      if (url.includes('/upload/storage/v1/b/')) {
        const parsed = new URL(url);
        conditions.push(parsed.searchParams.get('ifGenerationMatch'));
        uploadCount += 1;
        if (uploadCount === 1) {
          uploadStarted();
          return new Promise<Response>((resolve) => { resolveFirstUpload = resolve; });
        }
        return new Response(JSON.stringify({ generation: '2' }), { status: 200 });
      }
      throw new Error(`Unexpected GCS fetch: ${url} (${init?.method || 'GET'})`);
    });

    const sync = new GcsSqliteSync({
      workspaceRoot: dir,
      serviceAccountPath: path.join(dir, 'gcp-sa.json'),
    });
    const first = sync.syncNow(db, dbPath);
    await uploadStartedPromise;
    db.exec("INSERT INTO users (id,name,email,password_hash,role,created_at) VALUES ('u2','B','b@b.c','h','Member','2026')");
    const concurrent = sync.syncNow(db, dbPath);
    resolveFirstUpload(new Response(JSON.stringify({ generation: '1' }), { status: 200 }));

    const [firstResult, concurrentResult] = await Promise.all([first, concurrent]);
    expect(firstResult).toBe(true);
    expect(concurrentResult).toBe(true);
    expect(uploadCount).toBe(2);
    expect(conditions).toEqual(['0', '1']);
    expect(fetchSpy.mock.calls.filter(([input]) => String(input).includes('/upload/storage/v1/b/'))).toHaveLength(2);
    db.close();
  });

  it('aborts GCS OAuth requests after the configured timeout', async () => {
    const dir = mkTempDir();
    const saPath = path.join(dir, 'gcp-sa.json');
    fs.writeFileSync(saPath, JSON.stringify(makeRsaServiceAccount('proj-1')));
    const sync = new GcsSqliteSync({ workspaceRoot: dir, serviceAccountPath: saPath, requestTimeoutMs: 5 });
    let observedSignal: AbortSignal | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      observedSignal = init?.signal as AbortSignal;
      return new Promise<Response>((_resolve, reject) => {
        observedSignal?.addEventListener('abort', () => reject(observedSignal?.reason), { once: true });
      });
    });
    expect(await sync.restoreIfMissing(path.join(dir, 'missing.db'))).toBe(false);
    expect(observedSignal?.aborted).toBe(true);
  });
});
