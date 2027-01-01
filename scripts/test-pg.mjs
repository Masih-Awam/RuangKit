#!/usr/bin/env node
// Runs PostgreSQL + TimescaleDB repository/migration tests against an isolated
// temporary Docker container (or TEST_DATABASE_URL if already provided).
import { spawnSync } from 'node:child_process';

const IMAGE = 'timescale/timescaledb:2.18.2-pg17';
const CONTAINER = `ruangkit-pg-test-${process.pid}`;
const PORT = 55433;
const DB_URL =
  process.env.TEST_DATABASE_URL?.trim() ||
  `postgresql://ruangkit:ruangkit_test@127.0.0.1:${PORT}/ruangkit_test`;

const manageContainer = !process.env.TEST_DATABASE_URL?.trim();

function run(cmd, args, env = {}) {
  return spawnSync(cmd, args, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
}

async function main() {
  try {
  if (manageContainer) {
    console.log(`[test:pg] Starting isolated TimescaleDB container (${IMAGE})...`);
    const start = run('docker', [
      'run', '-d', '--rm',
      '--name', CONTAINER,
      '-e', 'POSTGRES_USER=ruangkit',
      '-e', 'POSTGRES_PASSWORD=ruangkit_test',
      '-e', 'POSTGRES_DB=ruangkit_test',
      '-p', `127.0.0.1:${PORT}:5432`,
      IMAGE,
    ]);
    if (start.status !== 0) {
      process.exitCode = start.status ?? 1;
      return;
    }

    let ready = false;
    for (let i = 0; i < 30; i++) {
      const check = spawnSync('docker', ['exec', CONTAINER, 'pg_isready', '-h', '127.0.0.1', '-U', 'ruangkit', '-d', 'ruangkit_test']);
      if (check.status === 0) {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!ready) {
      console.error('[test:pg] PostgreSQL failed to become ready in time.');
      process.exitCode = 1;
      return;
    }
  }

  console.log('[test:pg] Running PostgreSQL + TimescaleDB test suite...');
  const res = run(
    'npx',
    [
      'vitest', 'run', '--project', 'server',
      'apps/server/test/infrastructure/PostgresDatabase.test.ts',
      'apps/server/test/infrastructure/PostgresRepositories.test.ts',
      'apps/server/test/infrastructure/PostgresHistoryRepository.test.ts',
      'apps/server/test/infrastructure/PostgresMigration.test.ts',
      'apps/server/test/infrastructure/PostgresMigration006.test.ts',
      'apps/server/test/infrastructure/PostgresAuthConcurrency.test.ts',
      'apps/server/test/infrastructure/PostgresBackupRestore.test.ts',
      'apps/server/test/infrastructure/observability/ObservabilityPostgres.test.ts',
      'apps/server/test/infrastructure/observability/ObservabilityRetentionAndLimits.test.ts',
      'apps/server/test/features/observability/observabilityRoutes.test.ts',
      'apps/server/test/server.test.ts',
    ],
    { TEST_DATABASE_URL: DB_URL, TEST_PG_CONTAINER: manageContainer ? CONTAINER : '' }
  );
  process.exitCode = res.status ?? 1;
  } finally {
    if (manageContainer) {
      console.log('[test:pg] Cleaning up isolated container...');
      spawnSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' });
    }
  }
}

await main();
