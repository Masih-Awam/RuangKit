/**
 * Explicit operator CLI to bind a pre-SSO legacy RuangKit account (by email)
 * to a verified Nexus OIDC identity (issuer + subject).
 *
 * Usage:
 *   DATABASE_URL=postgresql://... npx tsx scripts/bind-nexus-identity.ts \
 *     --email owner@example.com --sub nexus-sub-123 [--iss https://masihawam.com/oidc]
 */
import { AuthUseCases } from '../apps/server/src/features/auth/AuthUseCases.ts';
import { JwksService } from '../apps/server/src/infrastructure/JwksService.ts';
import { resolvePostgresConfig } from '../apps/server/src/infrastructure/PostgresConfig.ts';
import { PostgresDatabase } from '../apps/server/src/infrastructure/PostgresDatabase.ts';
import {
  PostgresSessionRepository,
  PostgresUserRepository,
} from '../apps/server/src/infrastructure/PostgresRepositories.ts';
import { SecretStore } from '../apps/server/src/infrastructure/SecretStore.ts';

function readFlag(name: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1]!.trim() : '';
}

async function main(): Promise<void> {
  const email = readFlag('email');
  const sub = readFlag('sub');
  const iss = readFlag('iss') || process.env.NEXUS_ISSUER || 'https://masihawam.com/oidc';

  if (!email || !sub) {
    console.error('Usage: --email <legacy-email> --sub <nexus-sub> [--iss <nexus-issuer>]');
    process.exitCode = 1;
    return;
  }

  const db = new PostgresDatabase(resolvePostgresConfig());
  try {
    const secrets = new SecretStore();
    const userRepo = new PostgresUserRepository(db);
    const sessionRepo = new PostgresSessionRepository(db);
    const jwks = await JwksService.create(process.env.AUTH_JWKS_PRIVATE_JWK, db, secrets);
    const auth = new AuthUseCases(userRepo, sessionRepo, jwks);

    const bound = await auth.bindLegacyNexusIdentity({
      email,
      providerIss: iss,
      providerSub: sub,
    });
    console.log(JSON.stringify({ ok: true, ...bound }, null, 2));
  } finally {
    await db.close();
  }
}

void main();
