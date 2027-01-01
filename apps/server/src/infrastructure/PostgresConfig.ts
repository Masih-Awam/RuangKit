import fs from 'node:fs';

export interface PostgresPoolConfig {
  connectionString: string;
  max: number;
  idleTimeoutMillis: number;
  connectionTimeoutMillis: number;
  statementTimeoutMillis: number;
  ssl: false | { rejectUnauthorized: boolean; ca?: string };
  searchPath?: string;
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${name}: expected positive integer`);
  }
  return parsed;
}

export function redactDatabaseUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = '***';
    if (parsed.username) parsed.username = '***';
    for (const key of [...parsed.searchParams.keys()]) {
      parsed.searchParams.set(key, '***');
    }
    return parsed.toString();
  } catch {
    return '[invalid-database-url]';
  }
}

export function resolvePostgresConfig(env: NodeJS.ProcessEnv = process.env): PostgresPoolConfig {
  const connectionString = env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error('DATABASE_URL is required for PostgreSQL backend persistence');
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(connectionString);
  } catch {
    throw new Error('Invalid DATABASE_URL format');
  }
  if (parsedUrl.protocol !== 'postgres:' && parsedUrl.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use postgres:// or postgresql:// protocol');
  }

  const sslMode = (env.PG_SSL_MODE?.trim() || 'disable').toLowerCase();
  const urlSslMode = parsedUrl.searchParams.get('sslmode')?.trim().toLowerCase();
  if (urlSslMode && sslMode !== 'disable' && ['disable', 'allow', 'prefer', 'no-verify'].includes(urlSslMode)) {
    throw new Error(`DATABASE_URL sslmode=${urlSslMode} cannot weaken PG_SSL_MODE=${sslMode}`);
  }
  parsedUrl.searchParams.delete('sslmode');

  let ssl: PostgresPoolConfig['ssl'] = false;
  if (sslMode === 'require' || sslMode === 'verify-full' || sslMode === 'verify-ca') {
    const caPath = env.PG_SSL_CA_PATH?.trim();
    const ca = caPath ? fs.readFileSync(caPath, 'utf8') : undefined;
    ssl = {
      rejectUnauthorized: true,
      ...(ca ? { ca } : {}),
    };
  } else if (sslMode !== 'disable') {
    throw new Error(`Unsupported PG_SSL_MODE: ${sslMode}`);
  }

  return {
    connectionString: parsedUrl.toString(),
    max: parsePositiveInt(env.PG_POOL_MAX, 10, 'PG_POOL_MAX'),
    idleTimeoutMillis: parsePositiveInt(env.PG_IDLE_TIMEOUT_MS, 30_000, 'PG_IDLE_TIMEOUT_MS'),
    connectionTimeoutMillis: parsePositiveInt(env.PG_CONNECTION_TIMEOUT_MS, 5_000, 'PG_CONNECTION_TIMEOUT_MS'),
    statementTimeoutMillis: parsePositiveInt(env.PG_STATEMENT_TIMEOUT_MS, 10_000, 'PG_STATEMENT_TIMEOUT_MS'),
    ssl,
  };
}
