import crypto from 'node:crypto';
import type { AuthUser } from '../../src/types/iot.ts';
import type { ISessionRepository, IUserRepository, StoredUserRecord } from '../domain/ports.ts';
import { JwksService, type JwksDocument } from '../infrastructure/JwksService.ts';

const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;

export type AuthOutcome =
  | {
      ok: true;
      token: string;
      tokenType: 'Bearer';
      expiresIn: number;
      jwksUri: string;
      user: AuthUser;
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

  bootstrapAdministrator(input: { name: string; email: string; password: string }): boolean {
    const cleanName = input.name.trim();
    const cleanEmail = input.email.trim().toLowerCase();
    const password = input.password;
    if (
      !cleanName || cleanName.length < 2 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) ||
      password.length < 12 || password.length > 128 ||
      this.userRepo.hasAdministrator() || this.userRepo.findByEmail(cleanEmail)
    ) {
      return false;
    }
    return this.userRepo.createAdministratorIfNone({
      id: `usr-${crypto.randomBytes(6).toString('hex')}`,
      name: cleanName,
      email: cleanEmail,
      passwordHash: this.hashPassword(password),
      role: 'Administrator',
    });
  }

  register(input: { name: string; email: string; password: string }): AuthOutcome {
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
    if (!password || password.length < 6) {
      fieldErrors.password = 'Password min 6 characters.';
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

    if (this.userRepo.findByEmail(cleanEmail)) {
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
      passwordHash: this.hashPassword(password),
      role: 'Member',
    };

    this.userRepo.save(record);
    const user = this.toPublicUser(record);
    const token = this.issueSessionJwt(user);
    return {
      ok: true,
      token,
      tokenType: 'Bearer',
      expiresIn: SESSION_TTL_SECONDS,
      jwksUri: '/.well-known/jwks.json',
      user,
    };
  }

  login(input: { email: string; password: string }): AuthOutcome {
    const cleanEmail = input.email.trim().toLowerCase();
    const password = input.password;

    const fieldErrors: Record<string, string> = {};
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      fieldErrors.email = 'Valid email required.';
    }
    if (!password) {
      fieldErrors.password = 'Password required.';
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

    const stored = this.userRepo.findByEmail(cleanEmail);
    if (!stored || !this.verifyPassword(password, stored.passwordHash)) {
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
    const token = this.issueSessionJwt(user);
    return {
      ok: true,
      token,
      tokenType: 'Bearer',
      expiresIn: SESSION_TTL_SECONDS,
      jwksUri: '/.well-known/jwks.json',
      user,
    };
  }

  authenticateBearer(token: string | undefined): AuthUser | null {
    if (!token) return null;
    const claims = this.jwks.verifyJwt(token);
    if (!claims) return null;

    const now = Date.now();
    const sess = this.sessionRepo.findByTokenHash(this.hashToken(claims.jti));
    if (!sess || sess.userId !== claims.sub) return null;
    if (sess.expiresAt <= now) {
      this.sessionRepo.deleteByTokenHash(sess.tokenHash);
      return null;
    }

    const user = this.userRepo.findById(claims.sub);
    return user ? this.toPublicUser(user) : null;
  }

  logout(token: string | undefined): void {
    if (!token) return;
    const claims = this.jwks.verifyJwt(token);
    if (!claims) return;
    this.sessionRepo.deleteByTokenHash(this.hashToken(claims.jti));
  }

  private issueSessionJwt(user: AuthUser): string {
    const now = Date.now();
    this.sessionRepo.deleteExpired(now);
    const jti = crypto.randomBytes(16).toString('hex');
    this.sessionRepo.save({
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

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private hashPassword(password: string): string {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
  }

  private verifyPassword(password: string, storedHash: string): boolean {
    const [salt, expectedHex] = storedHash.split(':');
    if (!salt || !expectedHex) return false;
    const candidate = crypto.scryptSync(password, salt, 64);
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
