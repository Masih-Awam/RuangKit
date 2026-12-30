import crypto from 'node:crypto';
import fs from 'node:fs';
import { GoogleAuth } from 'google-auth-library';

export interface ServiceAccountKey {
  type?: string;
  client_email: string;
  private_key: string;
  project_id?: string;
}

const STORAGE_SCOPE = 'https://www.googleapis.com/auth/devstorage.read_write';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export function readServiceAccount(serviceAccountPath: string): ServiceAccountKey | null {
  try {
    if (!serviceAccountPath) return null;
    const parsed = JSON.parse(fs.readFileSync(serviceAccountPath, 'utf8')) as Partial<ServiceAccountKey>;
    if (parsed.type === 'service_account' && parsed.client_email && parsed.private_key) {
      return {
        type: parsed.type,
        client_email: parsed.client_email,
        private_key: parsed.private_key,
        project_id: parsed.project_id,
      };
    }
  } catch {
    // A missing or unreadable credential file is equivalent to no service account.
  }
  return null;
}

function base64Url(input: unknown): string {
  return Buffer.from(JSON.stringify(input)).toString('base64url');
}

export async function fetchServiceAccountAccessToken(
  account: ServiceAccountKey,
  request: typeof fetch = fetch,
): Promise<{ token: string; expiresInSeconds: number }> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url({ alg: 'RS256', typ: 'JWT' });
  const claim = base64Url({
    iss: account.client_email,
    scope: STORAGE_SCOPE,
    aud: TOKEN_URL,
    exp: now + 3600,
    iat: now,
  });
  const unsigned = `${header}.${claim}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), account.private_key).toString('base64url');
  const response = await request(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`,
    }),
  });
  const data = (await response.json()) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !data.access_token) {
    throw new Error(`GCS OAuth token error (${response.status}): ${data.error_description || data.error || 'unknown'}`);
  }
  return { token: data.access_token, expiresInSeconds: data.expires_in ?? 3600 };
}

export async function getGoogleAccessToken(): Promise<string> {
  const token = await new GoogleAuth({ scopes: [STORAGE_SCOPE] }).getAccessToken();
  if (token) return token;
  throw new Error('Google ADC did not return an access token.');
}
