import crypto from 'node:crypto';
import type { AuthUser } from '@ruangkit/contracts';
import { AppError } from '../../domain/errors.ts';
import type { ISessionRepository, IUserRepository, StoredUserRecord } from '../../domain/ports.ts';
import { JwksService, type JwksDocument } from '../../infrastructure/JwksService.ts';
import type { NexusVerifiedIdentity } from './NexusOidcClient.ts';

const SESSION_TTL_SECONDS = 15 * 60;
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
const REFRESH_TTL_MS = REFRESH_TTL_SECONDS * 1000;
const DUMMY_PASSWORD_SALT = 'ruangkit-auth-dummy-salt-v1';
const DUMMY_PASSWORD_HASH = `${DUMMY_PASSWORD_SALT}:${'00'.repeat(64)}`;
const MAX_CONCURRENT_SCRYPT = 2;
const MAX_PENDING_SCRYPT = 16;

class ScryptOverloadError extends Error {
  constructor() {
    super('Authentication hashing capacity exceeded.');
    this.name = 'ScryptOverloadError';
  }
}

export type AuthOutcome =
  | {
      ok: true;
      token: string;
      tokenType: 'Bearer';
      expiresIn: number;
      jwksUri: string;
      user: AuthUser;
      refreshToken: string;
    }
  | {
      ok: false;
      status: number;
      title: string;
      error: string;
      slug: string;
      fieldErrors?: Record<string, string>;
    };

export interface AuthUseCasesOptions {
  allowPublicRegistration?: boolean;
}

export class AuthUseCases {
  private readonly userRepo: IUserRepository;
  private readonly sessionRepo: ISessionRepository;
  private readonly jwks: JwksService;
  private readonly allowPublicRegistration: boolean;
  private activeScrypt = 0;
  private readonly scryptWaiters: Array<() => void> = [];

  constructor(
    userRepo: IUserRepository,
    sessionRepo: ISessionRepository,
    jwks: JwksService = new JwksService(),
    options: AuthUseCasesOptions = {}
  ) {
    this.userRepo = userRepo;
    this.sessionRepo = sessionRepo;
    this.jwks = jwks;
    this.allowPublicRegistration = options.allowPublicRegistration ?? true;
  }

  getJwks(): JwksDocument {
    return this.jwks.getJwks();
  }

  async signInWithNexusIdentity(identity: NexusVerifiedIdentity): Promise<AuthOutcome> {
    const cleanEmail = identity.email.trim().toLowerCase();
    const cleanName = (identity.name || cleanEmail.split('@')[0] || 'RuangKit User').trim();
    let stored = await this.userRepo.findByIdentity?.(identity.issuer, identity.sub);
    if (!stored) {
      const existingByEmail = await this.userRepo.findByEmail(cleanEmail);
      if (existingByEmail) {
        return {
          ok: false,
          status: 409,
          title: 'Identity Link Required',
          error: 'An unlinked legacy account uses this email. Explicit identity linking is required.',
          slug: 'identity-link-required',
        };
      }
      const newUser: StoredUserRecord = {
        id: `usr-${crypto.randomUUID().slice(0, 12)}`,
        name: cleanName,
        email: cleanEmail,
        passwordHash: '',
        role: 'Member',
      };
      await this.userRepo.save(newUser);
      await this.userRepo.linkIdentity?.(identity.issuer, identity.sub, newUser.id);
      stored = newUser;
    } else if (stored.name !== cleanName || stored.email !== cleanEmail) {
      stored = { ...stored, name: cleanName, email: cleanEmail };
      await this.userRepo.save(stored);
    }

    const user = this.toPublicUser(stored);
    const issued = await this.issueSession(user);
    return {
      ok: true,
      token: issued.token,
      tokenType: 'Bearer',
      expiresIn: SESSION_TTL_SECONDS,
      jwksUri: '/.well-known/jwks.json',
      user,
      refreshToken: issued.refreshToken,
    };
  }

  async bootstrapAdministrator(input: { name: string; email: string; password: string }): Promise<boolean> {
    const cleanName = input.name.trim();
    const cleanEmail = input.email.trim().toLowerCase();
    const password = input.password;
    if (
      !cleanName || cleanName.length < 2 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) ||
      password.length < 8 || password.length > 128 ||
      (await this.userRepo.hasAdministrator()) || (await this.userRepo.findByEmail(cleanEmail))
    ) {
      return false;
    }
    return this.userRepo.createAdministratorIfNone({
      id: `usr-${crypto.randomBytes(6).toString('hex')}`,
      name: cleanName,
      email: cleanEmail,
      passwordHash: await this.hashPassword(password),
      role: 'Administrator',
    });
  }

  async register(input: { name: string; email: string; password: string }): Promise<AuthOutcome> {
    if (!this.allowPublicRegistration) {
      return {
        ok: false,
        status: 403,
        title: 'Forbidden',
        error: 'Public registration is disabled.',
        slug: 'registration-disabled',
      };
    }
    const cleanName = input.name.trim();
    const cleanEmail = input.email.trim().toLowerCase();
    const password = input.password;

    const fieldErrors: Record<string, string> = {};
    if (!cleanName || cleanName.length < 2) {
      fieldErrors.name = 'Name min 2 characters.';
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      fieldErrors.email = 'Valid email required.';
    }
    if (!password || password.length < 8 || password.length > 128) {
      fieldErrors.password = 'Password must be 8-128 characters.';
    }
    if (Object.keys(fieldErrors).length > 0) {
      return {
        ok: false,
        status: 422,
        title: 'Unprocessable Content',
        error: Object.values(fieldErrors)[0],
        slug: 'validation-error',
        fieldErrors,
      };
    }

    if (await this.userRepo.findByEmail(cleanEmail)) {
      return {
        ok: false,
        status: 409,
        title: 'Conflict',
        error: 'Email already registered.',
        slug: 'email-conflict',
        fieldErrors: { email: 'Email already registered.' },
      };
    }

    let passwordHash: string;
    try {
      passwordHash = await this.hashPassword(password);
    } catch (err) {
      if (err instanceof ScryptOverloadError) {
        return {
          ok: false,
          status: 503,
          title: 'Service Unavailable',
          error: 'Authentication service is busy; retry shortly.',
          slug: 'auth-overloaded',
        };
      }
      throw err;
    }

    const record: StoredUserRecord = {
      id: `usr-${crypto.randomBytes(6).toString('hex')}`,
      name: cleanName,
      email: cleanEmail,
      passwordHash,
      role: 'Member',
    };

    try {
      await this.userRepo.save(record);
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
      const message = err instanceof Error ? err.message : '';
      if (code === '23505' || code === 'SQLITE_CONSTRAINT_UNIQUE' || message.includes('UNIQUE constraint failed')) {
        return {
          ok: false,
          status: 409,
          title: 'Conflict',
          error: 'Email already registered.',
          slug: 'email-conflict',
          fieldErrors: { email: 'Email already registered.' },
        };
      }
      throw err;
    }
    const user = this.toPublicUser(record);
    const issued = await this.issueSession(user);
    return {
      ok: true,
      token: issued.token,
      tokenType: 'Bearer',
      expiresIn: SESSION_TTL_SECONDS,
      jwksUri: '/.well-known/jwks.json',
      user,
      refreshToken: issued.refreshToken,
    };
  }

  async login(input: { email: string; password: string }): Promise<AuthOutcome> {
    const cleanEmail = input.email.trim().toLowerCase();
    const password = input.password;

    const fieldErrors: Record<string, string> = {};
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      fieldErrors.email = 'Valid email required.';
    }
    if (!password || password.length > 128) {
      fieldErrors.password = 'Password must be 1-128 characters.';
    }
    if (Object.keys(fieldErrors).length > 0) {
      return {
        ok: false,
        status: 422,
        title: 'Unprocessable Content',
        error: Object.values(fieldErrors)[0],
        slug: 'validation-error',
        fieldErrors,
      };
    }

    const stored = await this.userRepo.findByEmail(cleanEmail);
    let passwordMatches: boolean;
    try {
      passwordMatches = stored
        ? await this.verifyPassword(password, stored.passwordHash)
        : await this.verifyPassword(password, DUMMY_PASSWORD_HASH);
    } catch (err) {
      if (err instanceof ScryptOverloadError) {
        return {
          ok: false,
          status: 503,
          title: 'Service Unavailable',
          error: 'Authentication service is busy; retry shortly.',
          slug: 'auth-overloaded',
        };
      }
      throw err;
    }
    if (!stored || !passwordMatches) {
      return {
        ok: false,
        status: 401,
        title: 'Unauthorized',
        error: 'Invalid email or password.',
        slug: 'invalid-credentials',
        fieldErrors: { password: 'Invalid email or password.' },
      };
    }

    const user = this.toPublicUser(stored);
    const issued = await this.issueSession(user);
    return {
      ok: true,
      token: issued.token,
      tokenType: 'Bearer',
      expiresIn: SESSION_TTL_SECONDS,
      jwksUri: '/.well-known/jwks.json',
      user,
      refreshToken: issued.refreshToken,
    };
  }

  async refresh(refreshToken: string | undefined): Promise<AuthOutcome> {
    if (!refreshToken || !/^[A-Za-z0-9_-]{40,128}$/.test(refreshToken) || !this.sessionRepo.rotateRefreshToken) {
      return this.invalidRefresh();
    }
    const now = Date.now();
    const replacement = crypto.randomBytes(48).toString('base64url');
    const rotated = await this.sessionRepo.rotateRefreshToken(
      this.hashToken(refreshToken), this.hashToken(replacement), now, now + REFRESH_TTL_MS
    );
    if (!rotated) return this.invalidRefresh();
    const stored = await this.userRepo.findById(rotated.userId);
    if (!stored) {
      await this.sessionRepo.revokeRefreshFamily?.(rotated.familyId);
      return this.invalidRefresh();
    }
    const user = this.toPublicUser(stored);
    let token: string;
    try {
      token = await this.issueAccessJwt(user, rotated.familyId);
    } catch (err) {
      if (err instanceof Error && err.name === 'SessionFamilyRevokedError') {
        return this.invalidRefresh();
      }
      throw err;
    }
    if (await this.sessionRepo.isRefreshFamilyRevoked?.(rotated.familyId)) {
      await this.sessionRepo.revokeRefreshFamily?.(rotated.familyId);
      return this.invalidRefresh();
    }
    return { ok: true, token, tokenType: 'Bearer', expiresIn: SESSION_TTL_SECONDS,
      jwksUri: '/.well-known/jwks.json', user, refreshToken: replacement };
  }

  async logoutRefresh(refreshToken: string | undefined): Promise<string | null> {
    if (!refreshToken || !/^[A-Za-z0-9_-]{40,128}$/.test(refreshToken)) return null;
    return (await this.sessionRepo.revokeRefreshToken?.(this.hashToken(refreshToken))) ?? null;
  }

  async authenticateBearer(token: string | undefined): Promise<AuthUser | null> {
    if (!token) return null;
    const claims = this.jwks.verifyJwt(token);
    if (!claims) return null;

    const now = Date.now();
    const sess = await this.sessionRepo.findByTokenHash(this.hashToken(claims.jti));
    if (!sess || sess.userId !== claims.sub) return null;
    if (sess.expiresAt <= now) {
      await this.sessionRepo.deleteByTokenHash(sess.tokenHash);
      return null;
    }
    if (sess.familyId && (await this.sessionRepo.isRefreshFamilyRevoked?.(sess.familyId))) {
      await this.sessionRepo.deleteByTokenHash(sess.tokenHash);
      return null;
    }

    const user = await this.userRepo.findById(claims.sub);
    return user ? this.toPublicUser(user) : null;
  }

  async logout(token: string | undefined): Promise<{ userId: string; familyId?: string } | null> {
    if (!token) return null;
    const claims = this.jwks.verifyJwt(token);
    if (!claims) return null;
    const tokenHash = this.hashToken(claims.jti);
    const existing = await this.sessionRepo.findByTokenHash(tokenHash);
    await this.sessionRepo.deleteByTokenHash(tokenHash);
    return existing ? { userId: existing.userId, familyId: existing.familyId } : { userId: claims.sub };
  }

  private async issueSession(user: AuthUser): Promise<{ token: string; refreshToken: string }> {
    const now = Date.now();
    await this.sessionRepo.deleteExpired(now);
    const familyId = crypto.randomBytes(16).toString('hex');
    const refreshToken = crypto.randomBytes(48).toString('base64url');
    if (this.sessionRepo.saveRefreshToken) {
      await this.sessionRepo.saveRefreshToken(this.hashToken(refreshToken), user.id, familyId, now, now + REFRESH_TTL_MS);
    }
    return { token: await this.issueAccessJwt(user, familyId), refreshToken };
  }

  private async issueAccessJwt(user: AuthUser, familyId?: string): Promise<string> {
    const now = Date.now();
    await this.sessionRepo.deleteExpired(now);
    const jti = crypto.randomBytes(16).toString('hex');
    await this.sessionRepo.save({
      tokenHash: this.hashToken(jti),
      userId: user.id,
      ...(familyId ? { familyId } : {}),
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS,
    });
    return this.jwks.signJwt({
      sub: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      jti,
      ttlSeconds: SESSION_TTL_SECONDS,
    });
  }

  private invalidRefresh(): AuthOutcome {
    return { ok: false, status: 401, title: 'Unauthorized', error: 'Valid refresh session required.', slug: 'unauthorized' };
  }

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private async derivePassword(password: string, salt: string): Promise<Buffer> {
    if (this.activeScrypt >= MAX_CONCURRENT_SCRYPT) {
      if (this.scryptWaiters.length >= MAX_PENDING_SCRYPT) {
        throw new ScryptOverloadError();
      }
      await new Promise<void>((resolve) => {
        this.scryptWaiters.push(resolve);
      });
    }
    this.activeScrypt += 1;
    try {
      return await new Promise<Buffer>((resolve, reject) => {
        crypto.scrypt(password, salt, 64, { N: 1 << 17, maxmem: 256 * 1024 * 1024 }, (error, key) => {
          if (error) reject(error);
          else resolve(key);
        });
      });
    } finally {
      this.activeScrypt -= 1;
      const next = this.scryptWaiters.shift();
      if (next) next();
    }
  }

  private async hashPassword(password: string): Promise<string> {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = (await this.derivePassword(password, salt)).toString('hex');
    return `${salt}:${derived}`;
  }

  private async verifyPassword(password: string, storedHash: string): Promise<boolean> {
    const [salt, expectedHex] = storedHash.split(':');
    if (!salt || !expectedHex) return false;
    const candidate = await this.derivePassword(password, salt);
    const expected = Buffer.from(expectedHex, 'hex');
    if (candidate.length !== expected.length) return false;
    return crypto.timingSafeEqual(candidate, expected);
  }

  /**
   * Explicit operator binding for migrating a pre-SSO legacy account to a Nexus (iss, sub) identity
   * without trusting unverified email-only matching during interactive sign-in.
   */
  async bindLegacyNexusIdentity(input: {
    email: string;
    providerIss: string;
    providerSub: string;
  }): Promise<{ userId: string; email: string; providerIss: string; providerSub: string }> {
    const cleanEmail = input.email.trim().toLowerCase();
    const providerIss = input.providerIss.trim();
    const providerSub = input.providerSub.trim();
    if (!cleanEmail || !providerIss || !providerSub) {
      throw new AppError(422, 'Unprocessable Content', 'email, providerIss, and providerSub are required.', 'validation-error');
    }
    if (!this.userRepo.findByIdentity || !this.userRepo.linkIdentity) {
      throw new AppError(501, 'Not Implemented', 'Identity mapping is not supported by this repository.', 'not-implemented');
    }
    const existingAccount = await this.userRepo.findByEmail(cleanEmail);
    if (!existingAccount) {
      throw new AppError(404, 'Not Found', `Legacy account not found for ${cleanEmail}.`, 'user-not-found');
    }
    const existingBinding = await this.userRepo.findByIdentity(providerIss, providerSub);
    if (existingBinding && existingBinding.id !== existingAccount.id) {
      throw new AppError(
        409,
        'Conflict',
        `Nexus identity (${providerIss}, ${providerSub}) is already bound to another account (${existingBinding.email}).`,
        'identity-conflict'
      );
    }
    await this.userRepo.linkIdentity(providerIss, providerSub, existingAccount.id);
    return {
      userId: existingAccount.id,
      email: existingAccount.email,
      providerIss,
      providerSub,
    };
  }

  private toPublicUser(u: StoredUserRecord): AuthUser {
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
    };
  }
}
