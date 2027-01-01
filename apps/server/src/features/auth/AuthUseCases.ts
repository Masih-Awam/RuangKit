import crypto from 'node:crypto';
import type { AuthUser } from '@ruangkit/contracts';
import type { ISessionRepository, IUserRepository, StoredUserRecord } from '../../domain/ports.ts';
import { JwksService, type JwksDocument } from '../../infrastructure/JwksService.ts';

const SESSION_TTL_SECONDS = 15 * 60;
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
const REFRESH_TTL_MS = REFRESH_TTL_SECONDS * 1000;
const DUMMY_PASSWORD_SALT = 'ruangkit-auth-dummy-salt-v1';
const DUMMY_PASSWORD_HASH = `${DUMMY_PASSWORD_SALT}:${'00'.repeat(64)}`;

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

export class AuthUseCases {
  private readonly userRepo: IUserRepository;
  private readonly sessionRepo: ISessionRepository;
  private readonly jwks: JwksService;

  constructor(
    userRepo: IUserRepository,
    sessionRepo: ISessionRepository,
    jwks: JwksService = new JwksService()
  ) {
    this.userRepo = userRepo;
    this.sessionRepo = sessionRepo;
    this.jwks = jwks;
  }

  getJwks(): JwksDocument {
    return this.jwks.getJwks();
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

    const record: StoredUserRecord = {
      id: `usr-${crypto.randomBytes(6).toString('hex')}`,
      name: cleanName,
      email: cleanEmail,
      passwordHash: await this.hashPassword(password),
      role: 'Member',
    };

    await this.userRepo.save(record);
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
    const passwordMatches = stored
      ? await this.verifyPassword(password, stored.passwordHash)
      : await this.verifyPassword(password, DUMMY_PASSWORD_HASH);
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
    return { ok: true, token: await this.issueAccessJwt(user), tokenType: 'Bearer', expiresIn: SESSION_TTL_SECONDS,
      jwksUri: '/.well-known/jwks.json', user, refreshToken: replacement };
  }

  async logoutRefresh(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken || !/^[A-Za-z0-9_-]{40,128}$/.test(refreshToken)) return;
    await this.sessionRepo.revokeRefreshToken?.(this.hashToken(refreshToken));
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

    const user = await this.userRepo.findById(claims.sub);
    return user ? this.toPublicUser(user) : null;
  }

  async logout(token: string | undefined): Promise<void> {
    if (!token) return;
    const claims = this.jwks.verifyJwt(token);
    if (!claims) return;
    await this.sessionRepo.deleteByTokenHash(this.hashToken(claims.jti));
  }

  private async issueSession(user: AuthUser): Promise<{ token: string; refreshToken: string }> {
    const now = Date.now();
    await this.sessionRepo.deleteExpired(now);
    const familyId = crypto.randomBytes(16).toString('hex');
    const refreshToken = crypto.randomBytes(48).toString('base64url');
    if (this.sessionRepo.saveRefreshToken) {
      await this.sessionRepo.saveRefreshToken(this.hashToken(refreshToken), user.id, familyId, now, now + REFRESH_TTL_MS);
    }
    return { token: await this.issueAccessJwt(user), refreshToken };
  }

  private async issueAccessJwt(user: AuthUser): Promise<string> {
    const now = Date.now();
    await this.sessionRepo.deleteExpired(now);
    const jti = crypto.randomBytes(16).toString('hex');
    await this.sessionRepo.save({
      tokenHash: this.hashToken(jti),
      userId: user.id,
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
    return new Promise((resolve, reject) => {
      crypto.scrypt(password, salt, 64, { N: 1 << 17, maxmem: 256 * 1024 * 1024 }, (error, key) => {
        if (error) reject(error);
        else resolve(key);
      });
    });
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

  private toPublicUser(u: StoredUserRecord): AuthUser {
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
    };
  }
}
