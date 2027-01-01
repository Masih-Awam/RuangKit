// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  ApiProblemError,
  fetchAuthJwks,
  inspectCoreDbRequest,
  loginRequest,
  logoutRequest,
  registerRequest,
  runCoreConsoleRequest,
  type JwksPublicKey,
} from '../../../src/shared/infrastructure/authClient.ts';

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function createRealEs256Jwt(kid = 'kid-1') {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const privJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const pubJwk: JwksPublicKey = {
    kty: 'EC',
    crv: 'P-256',
    x: privJwk.x!,
    y: privJwk.y!,
    kid,
    use: 'sig',
    alg: 'ES256',
  };
  const headerB64 = toBase64Url(new TextEncoder().encode(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid })));
  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify({ sub: 'u1', iss: 'ruangkit-cloud', aud: 'ruangkit-api', exp: Math.floor(Date.now() / 1000) + 3600 })));
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    kp.privateKey,
    new TextEncoder().encode(`${headerB64}.${payloadB64}`)
  );
  const sigB64 = toBase64Url(new Uint8Array(sigBuf));
  return { token: `${headerB64}.${payloadB64}.${sigB64}`, pubJwk };
}

describe('src/infrastructure/authClient', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('constructs ApiProblemError for 5xx and 4xx problems', () => {
    const err500 = new ApiProblemError({
      type: 't',
      title: 'Server Error',
      status: 500,
      detail: 'secret',
    });
    expect(err500.message).toBe('Internal service error. Check server logs using Trace ID.');
    expect(err500.name).toBe('ApiProblemError');

    const err400 = new ApiProblemError({ type: 't', title: 'Bad', status: 400, detail: 'bad field' });
    expect(err400.message).toBe('bad field');

    const err404 = new ApiProblemError({ type: 't', title: 'Not Found', status: 404, detail: '' });
    expect(err404.message).toBe('Not Found');
  });

  it('fetches JWKS with safe path normalization, cache busting, and error handling', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ keys: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ keys: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ keys: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response('err', { status: 503 }));

    await expect(fetchAuthJwks()).resolves.toEqual({ keys: [] });
    expect(fetchSpy.mock.calls[0][0]).toBe('/.well-known/jwks.json');

    await fetchAuthJwks('https://evil.example/jwks', true);
    expect(String(fetchSpy.mock.calls[1][0])).toMatch(/^\/\.well-known\/jwks\.json\?t=/);

    await fetchAuthJwks('/api/jwks?v=1', true);
    expect(String(fetchSpy.mock.calls[2][0])).toMatch(/^\/api\/jwks\?v=1&t=/);

    await expect(fetchAuthJwks('/.well-known/jwks.json')).rejects.toThrow('Failed to load JWKS');
  });

  it('handles loginRequest, registerRequest, ES256 JWKS verification, cache-bust retry, and error parsing', async () => {
    const { token, pubJwk } = await createRealEs256Jwt('k-real');
    const authPayload = {
      token,
      jwksUri: '/.well-known/jwks.json',
      user: { id: 'u1', name: 'A', email: 'a@b.c', role: 'Administrator' },
      state: {},
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // Login: stale JWKS first, then cache-bust retry finds pubJwk -> verified!
    fetchSpy
      .mockResolvedValueOnce(new Response(JSON.stringify(authPayload), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ keys: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ keys: [pubJwk] }), { status: 200 }));
    const resLogin = await loginRequest('a@b.c', 'pw');
    expect(resLogin.token).toBe(token);

    // Register: immediate JWKS hit
    fetchSpy
      .mockResolvedValueOnce(new Response(JSON.stringify(authPayload), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ keys: [pubJwk] }), { status: 200 }));
    const resReg = await registerRequest('A', 'a@b.c', 'pw');
    expect(resReg.user.id).toBe('u1');

    // Invalid JWT shapes / headers / missing key / bad signature -> 401
    const badTokens = [
      'only.two',
      '!!!.payload.sig',
      `${toBase64Url(new TextEncoder().encode(JSON.stringify({ alg: 'HS256', typ: 'JWT', kid: 'k-real' })))}.p.s`,
      token, // missing key in JWKS
      `${token.slice(0, -4)}AAAA`, // bad signature
    ];
    for (let i = 0; i < badTokens.length; i += 1) {
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ ...authPayload, token: badTokens[i] }), { status: 200 })
      );
      if (i >= 3) {
        fetchSpy.mockResolvedValueOnce(
          new Response(JSON.stringify({ keys: i === 3 ? [] : [pubJwk] }), { status: 200 })
        );
        if (i === 3) {
          fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ keys: [] }), { status: 200 }));
        }
      }
      if (i % 2 === 0) {
        await expect(loginRequest('a@b.c', 'pw')).rejects.toMatchObject({ problem: { status: 401 } });
      } else {
        await expect(registerRequest('A', 'a@b.c', 'pw')).rejects.toMatchObject({ problem: { status: 401 } });
      }
    }

    // Problem response parsing variants on login/register
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: 502, detail: 'leaky', fieldErrors: { x: '1' } }), {
        status: 502,
        headers: { traceparent: '00-abcdef1234567890abcdef1234567890-1234567890abcdef-01' },
      })
    );
    await expect(loginRequest('a@b.c', 'pw')).rejects.toMatchObject({
      problem: { status: 502, title: 'Server Error', traceId: 'abcdef12', fieldErrors: undefined },
    });

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'legacy err' }), { status: 422 })
    );
    await expect(loginRequest('a@b.c', 'pw')).rejects.toMatchObject({
      problem: { status: 422, title: 'Request Failed', detail: 'legacy err' },
    });

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 400 }));
    await expect(registerRequest('A', 'a@b.c', 'pw')).rejects.toMatchObject({
      problem: { status: 400, detail: 'Registration failed.' },
    });

    fetchSpy.mockResolvedValueOnce(new Response('not-json', { status: 500 }));
    await expect(loginRequest('a@b.c', 'pw')).rejects.toMatchObject({
      problem: { status: 500, title: 'Server Error' },
    });

    fetchSpy.mockResolvedValueOnce(new Response('not-json', { status: 403 }));
    await expect(registerRequest('A', 'a@b.c', 'pw')).rejects.toMatchObject({
      problem: { status: 403, title: 'Request Failed', detail: 'Registration failed.' },
    });

    // Fallback when subtle crypto is unavailable
    vi.stubGlobal('crypto', {});
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ ...authPayload, token: 'opaque' }), { status: 200 })
    );
    await expect(loginRequest('a@b.c', 'pw')).rejects.toMatchObject({ problem: { status: 401 } });
  });

  it('handles logoutRequest, inspectCoreDbRequest, and runCoreConsoleRequest', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    fetchSpy.mockRejectedValueOnce(new Error('offline'));
    await expect(logoutRequest('tok')).rejects.toThrow('offline');
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ status: 500, title: 'Server Error' }), { status: 500 }));
    await expect(logoutRequest('tok')).rejects.toBeInstanceOf(ApiProblemError);
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await expect(logoutRequest('tok')).resolves.toBeUndefined();

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ dbPath: '', sizeBytes: 0, tables: [], activeTable: 'core_logs', rows: [] }), { status: 200 })
    );
    const db = await inspectCoreDbRequest('tok', 'c1', 'core_logs');
    expect(db.activeTable).toBe('core_logs');

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'bad table' }), { status: 400 }));
    await expect(inspectCoreDbRequest('tok', 'c1', 'bad', 10)).rejects.toBeInstanceOf(ApiProblemError);

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, command: 'ping', output: 'pong' }), { status: 200 })
    );
    const con = await runCoreConsoleRequest('tok', 'c1', 'ping');
    expect(con.output).toBe('pong');

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'denied' }), { status: 403 }));
    await expect(runCoreConsoleRequest('tok', 'c1', 'ping')).rejects.toBeInstanceOf(ApiProblemError);
  });
});

describe('authClient Tuya IR proxy requests', () => {
  it('forwards canonical press and remediation through the Node Core proxy with auth', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ id: 'cmd-1', status: 'accepted' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    const { sendTuyaIrCodeRequest, remediateTuyaIrOperationRequest } = await import(
      '../../../src/shared/infrastructure/authClient.ts'
    );
    await sendTuyaIrCodeRequest('tok', 'core-1', 'code/1', 'req-1');
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe('/api/cores/core-1/tuya/ir/codes/code%2F1/send');
    const sendInit = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    expect(sendInit.method).toBe('POST');
    expect((sendInit.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(String(sendInit.body))).toEqual({ value: 'press', requestId: 'req-1' });
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: 409, title: 'IR cleanup remediation required', detail: 'pending' }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      })
    );
    await expect(
      remediateTuyaIrOperationRequest('tok', 'core-1', 'op-1')
    ).rejects.toThrow(/pending/);
    expect(String(fetchSpy.mock.calls[1]?.[0])).toBe('/api/cores/core-1/tuya/ir/operations/op-1/remediate');
    fetchSpy.mockRestore();
  });
});
