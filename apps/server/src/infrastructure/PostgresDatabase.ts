import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { redactDatabaseUrl, type PostgresPoolConfig } from './PostgresConfig.ts';
import { sanitizeDiagnosticText } from './observability/redaction.ts';

export interface SqlMigration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATION_LOCK_KEY = 742819301;

export class PostgresDatabase {
  private readonly pool: Pool;
  private readonly config: PostgresPoolConfig;
  private closed = false;

  constructor(config: PostgresPoolConfig) {
    this.config = config;
    this.pool = new Pool({
      connectionString: config.connectionString,
      max: config.max,
      idleTimeoutMillis: config.idleTimeoutMillis,
      connectionTimeoutMillis: config.connectionTimeoutMillis,
      statement_timeout: config.statementTimeoutMillis,
      ssl: config.ssl,
      ...(config.searchPath ? { options: `-c search_path=${config.searchPath},public` } : {}),
    });
    this.pool.on('error', (err) => {
      console.error(
        '[pg-pool] Unexpected idle client error:',
        sanitizeDiagnosticText(err.message, 300)
      );
    });
  }

  async query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: unknown[] = []
  ): Promise<QueryResult<T>> {
    return this.pool.query<T>(sql, params);
  }

  async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error(
          '[pg-tx] Rollback failed:',
          sanitizeDiagnosticText(
            rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
            300
          )
        );
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async runMigrations(migrations: SqlMigration[]): Promise<void> {
    const sorted = [...migrations].sort((a, b) => a.version - b.version);
    const maxKnownVersion = sorted.length > 0 ? sorted[sorted.length - 1].version : 0;

    const client = await this.pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      const existing = await client.query<{ version: number }>(
        'SELECT version FROM schema_migrations ORDER BY version ASC'
      );
      const appliedVersions = new Set(existing.rows.map((r) => r.version));
      const maxApplied = existing.rows.length > 0 ? existing.rows[existing.rows.length - 1].version : 0;

      if (maxApplied > maxKnownVersion) {
        throw new Error(
          `Database schema version ${maxApplied} is newer than supported version ${maxKnownVersion}`
        );
      }

      for (const migration of sorted) {
        if (appliedVersions.has(migration.version)) continue;
        await client.query('BEGIN');
        try {
          await client.query(migration.sql);
          await client.query(
            'INSERT INTO schema_migrations (version, name) VALUES ($1, $2)',
            [migration.version, migration.name]
          );
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw new Error(
            `Migration ${migration.version} (${migration.name}) failed on ${redactDatabaseUrl(this.config.connectionString)}: ${sanitizeDiagnosticText(
              err instanceof Error ? err.message : String(err),
              300
            )}`
          );
        }
      }
    } finally {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
      } catch {
        // ignore unlock error if connection is already broken
      }
      client.release();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.pool.end();
  }
}
