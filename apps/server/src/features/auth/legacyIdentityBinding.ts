import { AppError } from '../../domain/errors.ts';
import type { IUserRepository } from '../../domain/ports.ts';

export const CANONICAL_NEXUS_ISSUER = 'https://masihawam.com/oidc';

export interface LegacyIdentityBindResult {
  ok: true;
  dryRun: boolean;
  action: 'noop' | 'would_bind' | 'bound';
  userId: string;
  email: string;
  providerIss: string;
  providerSub: string;
}

/**
 * Explicit operator mapping from a stable legacy RuangKit user ID to a verified Nexus subject
 * under the fixed canonical issuer, without touching JWKS or matching by email alone.
 */
export async function bindLegacyUserIdentity(
  userRepo: Pick<IUserRepository, 'findById' | 'findByIdentity' | 'linkIdentity'>,
  input: { userId: string; sub: string; dryRun?: boolean }
): Promise<LegacyIdentityBindResult> {
  const userId = input.userId.trim();
  const providerSub = input.sub.trim();
  const dryRun = Boolean(input.dryRun);
  if (!userId || !providerSub) {
    throw new AppError(422, 'Unprocessable Content', 'userId and sub are required.', 'validation-error');
  }
  if (!userRepo.findByIdentity || !userRepo.linkIdentity) {
    throw new AppError(501, 'Not Implemented', 'Identity mapping is not supported by this repository.', 'not-implemented');
  }

  const existingAccount = await userRepo.findById(userId);
  if (!existingAccount) {
    throw new AppError(404, 'Not Found', `Legacy user ID not found: ${userId}.`, 'user-not-found');
  }

  const existingBinding = await userRepo.findByIdentity(CANONICAL_NEXUS_ISSUER, providerSub);
  if (existingBinding && existingBinding.id !== existingAccount.id) {
    throw new AppError(
      409,
      'Conflict',
      `Nexus subject (${CANONICAL_NEXUS_ISSUER}, ${providerSub}) is already bound to another user (${existingBinding.id}).`,
      'identity-conflict'
    );
  }

  const alreadyBound = existingBinding?.id === existingAccount.id;
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      action: alreadyBound ? 'noop' : 'would_bind',
      userId: existingAccount.id,
      email: existingAccount.email,
      providerIss: CANONICAL_NEXUS_ISSUER,
      providerSub,
    };
  }

  if (!alreadyBound) {
    await userRepo.linkIdentity(CANONICAL_NEXUS_ISSUER, providerSub, existingAccount.id);
  }

  return {
    ok: true,
    dryRun: false,
    action: alreadyBound ? 'noop' : 'bound',
    userId: existingAccount.id,
    email: existingAccount.email,
    providerIss: CANONICAL_NEXUS_ISSUER,
    providerSub,
  };
}
