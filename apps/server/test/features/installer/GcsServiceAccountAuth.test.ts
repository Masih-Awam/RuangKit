import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchServiceAccountAccessToken, readServiceAccount } from '../../../src/features/installer/GcsServiceAccountAuth.ts';

describe('GcsServiceAccountAuth', () => {
  const files: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const file of files) fs.rmSync(file, { recursive: true, force: true });
    files.length = 0;
  });

  it('loads only service-account credentials and tolerates a missing file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-gcs-auth-'));
    const file = path.join(dir, 'sa.json');
    files.push(dir);
    fs.writeFileSync(file, JSON.stringify({ type: 'service_account', client_email: 'sa@example.test', private_key: 'key' }));
    expect(readServiceAccount(file)?.client_email).toBe('sa@example.test');
    expect(readServiceAccount(path.join(dir, 'missing.json'))).toBeNull();
    fs.writeFileSync(file, JSON.stringify({ type: 'user', client_email: 'user@example.test', private_key: 'key' }));
    expect(readServiceAccount(file)).toBeNull();
  });

  it('exchanges a signed assertion with the GCS storage scope and retains expiry', async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const request = vi.fn<typeof fetch>(async (_input, init) => {
      const body = init?.body as URLSearchParams;
      const assertion = String(body.get('assertion'));
      const [header, claims, signature] = assertion.split('.');
      expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
      const parsedClaims = JSON.parse(Buffer.from(claims, 'base64url').toString()) as Record<string, unknown>;
      expect(parsedClaims.scope).toBe('https://www.googleapis.com/auth/devstorage.read_write');
      expect(parsedClaims.aud).toBe('https://oauth2.googleapis.com/token');
      expect(crypto.verify('RSA-SHA256', Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, 'base64url'))).toBe(true);
      return new Response(JSON.stringify({ access_token: 'ephemeral-token', expires_in: 900 }), { status: 200 });
    });
    const result = await fetchServiceAccountAccessToken({ type: 'service_account', client_email: 'sa@example.test', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }, request);
    expect(result).toEqual({ token: 'ephemeral-token', expiresInSeconds: 900 });
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]?.[0]).toBe('https://oauth2.googleapis.com/token');
  });

  it('rejects OAuth responses without an access token', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }));
    await expect(fetchServiceAccountAccessToken({ client_email: 'sa@example.test', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }, request))
      .rejects.toThrow('GCS OAuth token error (400): invalid_grant');
  });
});
