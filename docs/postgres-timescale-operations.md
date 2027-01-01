# PostgreSQL & TimescaleDB Operations

## Runtime Architecture
- **Web Backend**: Uses PostgreSQL 17 with TimescaleDB (`timescale/timescaledb:2.18.2-pg17`) as its sole production database (`DATABASE_URL`).
- **RuangKit Core**: Continues using local SQLite (`CORE_DB_PATH`). Do not migrate Core to PostgreSQL.
- **Single-Process Constraint**: Run **one** backend process per PostgreSQL database. Scheduler timers, WebSocket connections, and hourly history accumulators are in-process.

## Docker Compose Workflow
`docker-compose.postgres.yml` provisions `timescale/timescaledb:2.18.2-pg17` on a private internal bridge network (`ruangkit_internal`) with persistent named volume `ruangkit_pg_data` and `pg_isready` healthcheck.
1. Set `POSTGRES_PASSWORD` (and `DATABASE_URL`, `RUANGKIT_SECRET_KEY`) in `.env` (never commit secrets).
2. Start PostgreSQL: `docker compose -f docker-compose.postgres.yml up -d`
3. Start the single backend instance: `npm start`

## TimescaleDB Hypertables & Retention
- Hypertables (`sensor_history_hourly`, `energy_history`, `activity_history`) use `7 days` chunk intervals (`chunk_time_interval => INTERVAL '7 days'`), balancing chunk count (~13 chunks for 90 days) and whole-chunk drop efficiency.
- Native retention policies drop **whole chunks** once all rows in a chunk exceed the retention window:
  - `sensor_history_hourly`: `90 days`
  - `energy_history`: `90 days`
  - `activity_history`: `30 days`
- Partial-hour in-memory accumulators are lost on unexpected process crash; completed hours are never backfilled or overwritten after flush.

## Legacy SQLite to PostgreSQL Cutover (#30)
1. Stop all old SQLite backend writers before migration.
2. Back up the SQLite database + WAL sidecars and `RUANGKIT_SECRET_KEY` separately.
3. Provision PostgreSQL + TimescaleDB and run startup migrations once (or let the new backend initialize schema).
4. Dry-run first:
   `node scripts/migrate-sqlite-to-pg.mjs --source data/ruangkit.db --target "$DATABASE_URL" --dry-run`
5. Apply atomically to an empty target:
   `node scripts/migrate-sqlite-to-pg.mjs --source data/ruangkit.db --target "$DATABASE_URL" --apply`
6. Switch `DATABASE_URL` and start one backend instance. Sessions and refresh tokens are invalidated at cutover (users re-login); legacy unverified `energy_history` rows are excluded and counted.
7. **Rollback**: Stop the new backend and restore the original untouched SQLite file on the previous compatible release. Post-cutover PostgreSQL writes are not automatically reverse-migrated.

## PostgreSQL Backup & Staged Restore (#31)
- **Backup** (`pg_dump -Fc` + SHA-256 manifest, `0600` permissions):
  `node scripts/pg-backup.mjs backup --database-url "$DATABASE_URL" --out-dir backups/postgres`
- **Staged Restore** (into a separate clean database, using `timescaledb_pre_restore()` / `timescaledb_post_restore()`, leaving production untouched until validated; no PITR promise):
  `node scripts/pg-backup.mjs restore --dump backups/postgres/<file>.dump --staged-url "$STAGED_DATABASE_URL"`
- After validating counts and decryption with `RUANGKIT_SECRET_KEY`, stop the backend, switch `DATABASE_URL` to the validated database, and restart.
