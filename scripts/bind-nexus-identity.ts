/**
 * Explicit operator CLI to bind a stable legacy RuangKit user ID
 * to a verified Nexus OIDC subject under the fixed canonical issuer (https://masihawam.com/oidc).
 * Does not initialize JWKS or accept email/issuer overrides.
 *
 * Usage:
 *   DATABASE_URL=postgresql://... npx tsx scripts/bind-nexus-identity.ts \
 *     --user-id usr-legacy-1 --sub nexus-sub-123 [--dry-run]
 */
import {
  bindLegacyUserIdentity,
  CANONICAL_NEXUS_ISSUER,
} from '../apps/server/src/features/auth/legacyIdentityBinding.ts';
import { resolvePostgresConfig } from '../apps/server/src/infrastructure/PostgresConfig.ts';
import { PostgresDatabase } from '../apps/server/src/infrastructure/PostgresDatabase.ts';
import { PostgresUserRepository } from '../apps/server/src/infrastructure/PostgresRepositories.ts';

function readFlag(name: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1]!.trim() : '';
}

async function main(): Promise<void> {
  if (process.argv.includes('--email') || process.argv.includes('--iss')) {
    console.error(
      `Unsupported flag: use --user-id <id> and --sub <nexus-sub>. Canonical issuer is fixed to ${CANONICAL_NEXUS_ISSUER}.`
    );
    process.exitCode = 1;
    return;
  }

  const userId = readFlag('user-id');
  const sub = readFlag('sub');
  const dryRun = process.argv.includes('--dry-run');

  if (!userId || !sub) {
    console.error('Usage: --user-id <legacy-user-id> --sub <nexus-sub> [--dry-run]');
    process.exitCode = 1;
    return;
  }

  const db = new PostgresDatabase(resolvePostgresConfig());
  try {
    const userRepo = new PostgresUserRepository(db);
    const result = await bindLegacyUserIdentity(userRepo, { userId, sub, dryRun });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await db.close();
  }
}

void main();
