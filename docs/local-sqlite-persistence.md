# Local SQLite Persistence (RuangKit Core & Legacy Backend Reference)

RuangKit Web's backend now uses PostgreSQL + TimescaleDB (`DATABASE_URL`); see
`docs/postgres-timescale-operations.md`. RuangKit Core (`ruangkit-core`)
continues to use local, file-based SQLite (`CORE_DB_PATH`).

- Core database path: `CORE_DB_PATH` (direct CLI default:
  `./data/ruangkit-core.db`; installer-managed native data directory:
  `$XDG_DATA_HOME/ruangkit-core/data/ruangkit-core.db` on Linux; container
  default: `/app/data/ruangkit-core.db`).
- All Core database writes happen in place on local persistent storage.

## Deployment Constraint: One Instance Per Core SQLite Database

Run **exactly one Core process** per Core SQLite database file (and **one legacy
backend process** when reading/migrating a pre-PostgreSQL `ruangkit.db`). SQLite
WAL mode, `busy_timeout`, and in-process queues protect local concurrency, but
they do not provide multi-replica coordination across processes, hosts, or
shared network volumes. Do not run multiple replicas against the same SQLite
database file.

Mount the Core database directory on persistent storage so data survives
restarts and container redeployments:

- Legacy backend migration source: keep `data/ruangkit.db` (or `RUANGKIT_DB_PATH`)
  read-only/stopped while running `scripts/migrate-sqlite-to-postgres.mjs`.
- Core (Docker Compose): the `core_data` named volume is mounted at `/app/data`
  by `ruangkit-core/docker-compose.yml` and must not be removed during upgrades.
- Core (native install): keep the platform data directory created by the
  installer (`$XDG_DATA_HOME/ruangkit-core` or
  `~/.local/share/ruangkit-core` on Linux, `~/Library/Application Support/RuangKitCore`
  on macOS, `%LOCALAPPDATA%\\RuangKitCore` on Windows).

## Security and Durability

Both services keep SQLite in WAL mode with foreign keys enabled and a busy
timeout. On Unix, database files and `-wal`/`-shm` sidecars are created and
kept at mode `0600`; newly created data directories use mode `0700` where
supported. Symlinked database files are rejected.

Sensitive values stored in SQLite (Core tokens, Cloud MQTT passwords, JWKS
private keys, Tuya secrets) are encrypted at rest with AES-256-GCM using
`RUANGKIT_SECRET_KEY` (base64-encoded 32-byte key). Back up `RUANGKIT_SECRET_KEY`
separately from the database in a secrets manager. Restoring a database without
its matching key leaves encrypted secrets unreadable and fail-closed.

Existing SQLite files and schemas remain compatible: startup creates missing
tables/indexes and applies additive schema migrations without dropping data.

## Safe Transition From Existing GCS SQLite Snapshots

Older backend builds could synchronize `ruangkit-private-backups` (or the
configured `GCS_SQLITE_BUCKET`) manually. Automatic GCS restore and periodic
upload have been removed; remote objects are never deleted by this application.

To migrate without discarding data:

1. Stop all old backend instances before upgrading so no process writes to the
   database or uploads a snapshot during migration.
2. Keep the existing local `data/ruangkit.db` if it is present and healthy; it
   is the primary source of truth for the upgraded backend.
3. If the local database is missing or empty and only a GCS snapshot exists,
   download the last known snapshot manually with your own GCP credentials to a
   temporary location outside `data/`:
   ```bash
   gcloud storage cp \
     gs://<old-bucket>/ruangkit-cloud/ruangkit.db \
     /tmp/ruangkit-restored.db
   ```
   Inspect it (`sqlite3 /tmp/ruangkit-restored.db 'PRAGMA integrity_check;'`)
   before copying it to `data/ruangkit.db` with mode `0600`. Remove any stale
   `data/ruangkit.db-wal` and `data/ruangkit.db-shm` sidecars next to the
   restored file so an old empty database's WAL is not replayed.
4. If both local and remote copies exist, inspect both (sizes, recent records,
   `PRAGMA integrity_check`) and choose deliberately. Do not silently overwrite
   local data; keep a copy of both until verified.
5. Restore the same `RUANGKIT_SECRET_KEY` from the old deployment so encrypted
   secrets can be decrypted, then start the upgraded single backend instance and
   verify login, workspaces, and Core records.
6. Leave the old GCS backup object in place during the retention window. Delete
   it manually only after verifying the local migration and taking a new local
   backup.

## Local Backup and Restore

No automatic cloud backup is performed. Use local/operator-managed backups:

- Consistent online backup (backend or Core database):
  ```bash
  node scripts/db-backup.mjs backup data/ruangkit.db backups/
  ```
  This uses SQLite `VACUUM INTO` for a WAL-consistent snapshot, verifies `PRAGMA integrity_check`, and writes a `.manifest.json` with SHA-256 checksum and schema version (never secrets).
  For Core, use its configured `CORE_DB_PATH` instead (`sqlite3 /path/to/ruangkit-core.db ".backup ..."`).
- Store backups on operator-controlled storage with restricted permissions and
  back up `RUANGKIT_SECRET_KEY` separately.

To restore (offline only):

1. Stop the service (and any other instance using the file).
2. Run the offline restore CLI with explicit confirmation:
   ```bash
   node scripts/db-backup.mjs restore backups/ruangkit-<timestamp>.db data/ruangkit.db --confirm
   ```
   This verifies the manifest checksum and `PRAGMA integrity_check`, preserves a `.rollback-*` safety copy of the existing database, removes stale `-wal`/`-shm` sidecars, invalidates restored `sessions` and `refresh_tokens` (operators must re-login), and sets mode `0600`.
3. Confirm `RUANGKIT_SECRET_KEY` matches the backup, start one instance, and
   verify health/login and recent data.

## Acceptance Mapping

- **BE-11:** Local SQLite secret encryption, private file permissions, and
  separation of installer GCS distribution from database storage are retained;
  `GcsSqliteSync` and `GCS_SQLITE_BUCKET` database configuration are removed.
- **BE-15:** Cloud SQLite synchronization (`GcsSqliteSync`) is removed in favor
  of documented single-instance local persistence and operator backup/restore.
