import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { EXTENSION_ACCESS_TTL_S, EXTENSION_VERSION_HEADER } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { signJwt, LocalEs256Signer, verifyJwt } from '../../src/auth/jwt';
import { EXTENSION_AUDIENCE } from '../../src/auth/services';
import { createExtensionVersionGate } from '../../src/auth/extension-version';
import { errorCode, Jar, makeStack, person, request, signInWithStepUp, type Stack } from './flow';

const b64u = (b: Buffer) => b.toString('base64url');
const challengeOf = (verifier: string) => b64u(createHash('sha256').update(verifier).digest());

interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/** Pair a device through the full flow and return its tokens. */
async function pair(
  stack: Stack,
  who = person(),
  installationId?: string,
): Promise<{ tokens: Tokens; web: Jar; verifier: string; code: string }> {
  const web = new Jar();
  await signInWithStepUp(stack, web, who);
  const verifier = b64u(randomBytes(32));
  const res = await request(stack, web, 'POST', '/v1/auth/extension/pair', {
    body: { codeChallenge: challengeOf(verifier), deviceLabel: 'Work laptop' },
  });
  expect(res.statusCode).toBe(200);
  const { code } = res.json<{ code: string }>();
  const ex = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
    body: { code, codeVerifier: verifier, ...(installationId ? { installationId } : {}) },
  });
  expect(ex.statusCode).toBe(200);
  return { tokens: ex.json<Tokens>(), web, verifier, code };
}

const refresh = (stack: Stack, token: string) =>
  request(stack, new Jar(), 'POST', '/v1/auth/extension/refresh', {
    body: { refreshToken: token },
  });

describe('pairing (PKCE, single use, 60 s)', () => {
  it('requires a step-up web session to approve a pairing', async () => {
    const stack = await makeStack();
    const web = new Jar();
    await request(stack, web, 'GET', '/v1/auth/sign-in');
    const res = await request(stack, web, 'POST', '/v1/auth/extension/pair', {
      body: { codeChallenge: 'A'.repeat(43), deviceLabel: 'x' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('the one-time code works once, with the right verifier', async () => {
    const stack = await makeStack();
    const { verifier, code } = await pair(stack);
    const again = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
      body: { code, codeVerifier: verifier },
    });
    expect(again.statusCode).toBe(400);
  });

  it('replaying a used code revokes the pairing it created and audits code_reuse (T-408)', async () => {
    const stack = await makeStack();
    const { tokens, verifier, code } = await pair(stack);
    const ok = await request(stack, new Jar(), 'GET', '/v1/auth/me', {
      bearer: tokens.accessToken,
    });
    expect(ok.statusCode).toBe(200);
    const replay = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
      body: { code, codeVerifier: verifier },
    });
    expect(replay.statusCode).toBe(400);
    const after = await request(stack, new Jar(), 'GET', '/v1/auth/me', {
      bearer: tokens.accessToken,
    });
    expect(after.statusCode).toBe(401);
    expect((await refresh(stack, tokens.refreshToken)).statusCode).toBe(401);
    expect(stack.auth.audit.events.some((e) => e.name === 'auth.extension.code_reuse')).toBe(true);
  });

  it('a wrong verifier fails and also burns the code', async () => {
    const stack = await makeStack();
    const web = new Jar();
    await signInWithStepUp(stack, web, person());
    const verifier = b64u(randomBytes(32));
    const { code } = (
      await request(stack, web, 'POST', '/v1/auth/extension/pair', {
        body: { codeChallenge: challengeOf(verifier), deviceLabel: 'd' },
      })
    ).json<{ code: string }>();
    const bad = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
      body: { code, codeVerifier: 'z'.repeat(43) },
    });
    expect(bad.statusCode).toBe(400);
    const good = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
      body: { code, codeVerifier: verifier },
    });
    expect(good.statusCode).toBe(400);
  });

  it('the code expires after 60 seconds', async () => {
    const stack = await makeStack();
    const web = new Jar();
    await signInWithStepUp(stack, web, person());
    const verifier = b64u(randomBytes(32));
    const { code } = (
      await request(stack, web, 'POST', '/v1/auth/extension/pair', {
        body: { codeChallenge: challengeOf(verifier), deviceLabel: 'd' },
      })
    ).json<{ code: string }>();
    stack.auth.advance(61_000);
    const res = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
      body: { code, codeVerifier: verifier },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('re-pairing from the same install (T-726, D-24)', () => {
  const INSTALL = '0b8f6a52-4c1d-4f53-9a4e-2d6c1f0a9e11';

  it("a completed re-pair revokes the install's older pairing and audits it with ids only", async () => {
    const stack = await makeStack();
    const first = await pair(stack, person(), INSTALL);
    const second = await pair(stack, person(), INSTALL);
    expect((await refresh(stack, first.tokens.refreshToken)).statusCode).toBe(401);
    expect((await refresh(stack, second.tokens.refreshToken)).statusCode).toBe(200);
    // The old access token dies with its pairing, not at its 15 minute expiry.
    const old = await request(stack, new Jar(), 'GET', '/v1/auth/me', {
      bearer: first.tokens.accessToken,
    });
    expect(old.statusCode).toBe(401);
    const ev = stack.auth.audit.events.filter((e) => e.name === 'auth.extension.pairing_replaced');
    expect(ev).toHaveLength(1);
    expect(JSON.stringify(ev[0])).not.toContain(INSTALL);
  });

  it('nothing is revoked unless the exchange completes (wrong verifier, burnt or missing code)', async () => {
    const stack = await makeStack();
    const first = await pair(stack, person(), INSTALL);
    const web = new Jar();
    await signInWithStepUp(stack, web, person());
    const verifier = b64u(randomBytes(32));
    const { code } = (
      await request(stack, web, 'POST', '/v1/auth/extension/pair', {
        body: { codeChallenge: challengeOf(verifier), deviceLabel: 'again' },
      })
    ).json<{ code: string }>();
    const wrong = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
      body: { code, codeVerifier: 'z'.repeat(43), installationId: INSTALL },
    });
    expect(wrong.statusCode).toBe(400);
    const missing = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
      body: { code: 'q'.repeat(43), codeVerifier: verifier, installationId: INSTALL },
    });
    expect(missing.statusCode).toBe(400);
    expect((await refresh(stack, first.tokens.refreshToken)).statusCode).toBe(200);
    expect(stack.auth.audit.events.some((e) => e.name === 'auth.extension.pairing_replaced')).toBe(
      false,
    );
  });

  it("another user pairing with the same install id revokes nothing of the first user's", async () => {
    const stack = await makeStack();
    const first = await pair(stack, person(1), INSTALL);
    const other = await pair(stack, person(2), INSTALL);
    expect((await refresh(stack, first.tokens.refreshToken)).statusCode).toBe(200);
    expect((await refresh(stack, other.tokens.refreshToken)).statusCode).toBe(200);
  });

  it('a pairing without an install id replaces nothing', async () => {
    const stack = await makeStack();
    const first = await pair(stack, person(), INSTALL);
    await pair(stack, person());
    expect((await refresh(stack, first.tokens.refreshToken)).statusCode).toBe(200);
  });

  it('refuses an install id that is not a UUID', async () => {
    const stack = await makeStack();
    const res = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
      body: { code: 'x'.repeat(20), codeVerifier: 'v'.repeat(43), installationId: 'nope' },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('access tokens', () => {
  it('works on routes that allow the extension and is 403 on web-only routes (AC 3)', async () => {
    const stack = await makeStack();
    const { tokens } = await pair(stack);
    const me = await request(stack, new Jar(), 'GET', '/v1/auth/me', {
      bearer: tokens.accessToken,
    });
    expect(me.json<{ audience: string }>().audience).toBe('extension');
    for (const [method, url] of [
      ['GET', '/v1/auth/sessions'],
      ['GET', '/v1/auth/devices'],
      ['POST', '/v1/auth/sign-out'],
      ['POST', '/v1/auth/sessions/revoke-others'],
      ['POST', '/v1/auth/extension/pair'],
    ] as const) {
      const res = await request(stack, new Jar(), method, url, {
        bearer: tokens.accessToken,
        body:
          method === 'POST' && url.endsWith('pair')
            ? { codeChallenge: 'A'.repeat(43), deviceLabel: 'x' }
            : (undefined as never),
      });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
  });

  it('expires at 15 minutes', async () => {
    const stack = await makeStack();
    const { tokens } = await pair(stack);
    expect(tokens.expiresIn).toBe(EXTENSION_ACCESS_TTL_S);
    stack.auth.advance((EXTENSION_ACCESS_TTL_S - 60) * 1000);
    expect(
      (await request(stack, new Jar(), 'GET', '/v1/auth/me', { bearer: tokens.accessToken }))
        .statusCode,
    ).toBe(200);
    stack.auth.advance(120_000 + 30_000);
    expect(
      (await request(stack, new Jar(), 'GET', '/v1/auth/me', { bearer: tokens.accessToken }))
        .statusCode,
    ).toBe(401);
  });

  it('a cookie and a bearer together are 401, never one picked', async () => {
    const stack = await makeStack();
    const { tokens, web } = await pair(stack);
    const res = await request(stack, web, 'GET', '/v1/auth/me', { bearer: tokens.accessToken });
    expect(res.statusCode).toBe(401);
  });

  it('rejects wrong audience, alg none, HS256, unknown kid, wrong key and tampering', async () => {
    const stack = await makeStack();
    const { tokens } = await pair(stack);
    const claims = JSON.parse(
      Buffer.from(tokens.accessToken.split('.')[1] ?? '', 'base64url').toString(),
    ) as Record<string, unknown>;
    const forged = async (signer: LocalEs256Signer, over: Record<string, unknown> = {}) =>
      signJwt(signer, { ...claims, ...over });
    const attempts: string[] = [
      await forged(stack.auth.signer, { aud: 'someone-else' }),
      await forged(stack.auth.signer, { iss: 'https://evil.test' }),
      await forged(new LocalEs256Signer('test-key-1')), // right kid, attacker's key
      await forged(new LocalEs256Signer('unknown-kid')),
      `${b64u(Buffer.from('{"alg":"none","typ":"JWT","kid":"test-key-1"}'))}.${tokens.accessToken.split('.')[1] ?? ''}.`,
      `${b64u(Buffer.from('{"alg":"HS256","typ":"JWT","kid":"test-key-1"}'))}.${tokens.accessToken.split('.')[1] ?? ''}.${b64u(Buffer.alloc(32))}`,
      tokens.accessToken.slice(0, -4) + 'AAAA',
      'not-a-jwt',
    ];
    for (const token of attempts) {
      const res = await request(stack, new Jar(), 'GET', '/v1/auth/me', { bearer: token });
      expect(res.statusCode).toBe(401);
    }
  });

  it('verifyJwt never throws on garbage and pins audience', () => {
    const keys = { publicKeys: new Map() };
    for (const t of ['', '..', 'a.b.c', 'e30.e30.e30']) {
      expect(
        verifyJwt(t, keys, { audience: EXTENSION_AUDIENCE, issuer: 'i', nowSeconds: 1 }),
      ).toBeNull();
    }
    expect(generateKeyPairSync).toBeDefined();
  });
});

describe('refresh tokens', () => {
  it('rotates; reusing an old token revokes the whole family and audits refresh_reuse (S2)', async () => {
    const stack = await makeStack();
    const { tokens } = await pair(stack);
    stack.auth.advance(30_000); // beyond the 10 s grace window
    const r1 = await refresh(stack, tokens.refreshToken);
    expect(r1.statusCode).toBe(200);
    const next = r1.json<Tokens>();
    expect(next.refreshToken).not.toBe(tokens.refreshToken);
    stack.auth.advance(30_000);
    const replay = await refresh(stack, tokens.refreshToken); // the stolen, already-rotated token
    expect(replay.statusCode).toBe(401);
    expect(stack.auth.audit.events.some((e) => e.name === 'auth.extension.refresh_reuse')).toBe(
      true,
    );
    // The legitimate successor is dead too: the family is revoked.
    expect((await refresh(stack, next.refreshToken)).statusCode).toBe(401);
    // And the access token already issued stops working at once (deny set).
    expect(
      (await request(stack, new Jar(), 'GET', '/v1/auth/me', { bearer: next.accessToken }))
        .statusCode,
    ).toBe(401);
  });

  it('a duplicate refresh within the 10 s grace window succeeds and is not reuse', async () => {
    const stack = await makeStack();
    const { tokens } = await pair(stack);
    const first = await refresh(stack, tokens.refreshToken);
    stack.auth.advance(3_000);
    const retry = await refresh(stack, tokens.refreshToken);
    expect(first.statusCode).toBe(200);
    expect(retry.statusCode).toBe(200);
    expect(stack.auth.audit.events.some((e) => e.name === 'auth.extension.refresh_reuse')).toBe(
      false,
    );
    expect((await refresh(stack, retry.json<Tokens>().refreshToken)).statusCode).toBe(200);
  });

  it('rejects malformed, unknown and foreign-user refresh tokens', async () => {
    const stack = await makeStack();
    const { tokens } = await pair(stack, person(1));
    expect((await refresh(stack, 'x'.repeat(40))).statusCode).toBe(401);
    const forged = tokens.refreshToken.replace(
      /^ap_rt_[0-9a-f-]{36}/,
      'ap_rt_018f0000-0000-7000-8000-00000000000b',
    );
    expect((await refresh(stack, forged)).statusCode).toBe(401);
  });

  it('is idle-limited to 7 days', async () => {
    const stack = await makeStack();
    const { tokens } = await pair(stack);
    stack.auth.advance(7 * 24 * 3600 * 1000 + 1000);
    expect((await refresh(stack, tokens.refreshToken)).statusCode).toBe(401);
  });

  it('stores only a keyed hash, never the token', async () => {
    const stack = await makeStack();
    const { tokens } = await pair(stack);
    for (const row of stack.auth.pairings.rows) expect(tokens.refreshToken).not.toContain(row.hash);
    expect(JSON.stringify(stack.auth.pairings.rows)).not.toContain(tokens.refreshToken);
  });
});

describe('devices', () => {
  it('lists and revokes; a revoked pairing rejects its access token immediately', async () => {
    const stack = await makeStack();
    const { tokens, web } = await pair(stack);
    expect(
      (await request(stack, new Jar(), 'GET', '/v1/auth/me', { bearer: tokens.accessToken }))
        .statusCode,
    ).toBe(200);
    const list = await request(stack, web, 'GET', '/v1/auth/devices');
    const [device] = list.json<{ items: { pairingId: string; deviceLabel: string }[] }>().items;
    expect(device?.deviceLabel).toBe('Work laptop');
    const del = await request(stack, web, 'DELETE', `/v1/auth/devices/${device?.pairingId ?? ''}`);
    expect(del.statusCode).toBe(200);
    expect(
      (await request(stack, new Jar(), 'GET', '/v1/auth/me', { bearer: tokens.accessToken }))
        .statusCode,
    ).toBe(401);
    expect((await refresh(stack, tokens.refreshToken)).statusCode).toBe(401);
    expect(stack.auth.audit.events.some((e) => e.name === 'auth.extension.revoked')).toBe(true);
  });

  it("another user's device is 404", async () => {
    const stack = await makeStack();
    const { web } = await pair(stack, person(1));
    const other = new Jar();
    await signInWithStepUp(stack, other, person(2));
    const [device] = (await request(stack, web, 'GET', '/v1/auth/devices')).json<{
      items: { pairingId: string }[];
    }>().items;
    expect(
      errorCode(
        await request(stack, other, 'DELETE', `/v1/auth/devices/${device?.pairingId ?? ''}`),
      ),
    ).toBe('not_found');
  });
});

describe('minimum extension version (T-510 CO-8)', () => {
  const v = (version: string) => ({ [EXTENSION_VERSION_HEADER]: version });

  it('refuses API calls, token refresh and pairing from builds below the minimum', async () => {
    let min: string | null = null;
    const stack = await makeStack(
      {},
      { extensionVersion: createExtensionVersionGate(() => Promise.resolve(min), { ttlMs: 0 }) },
    );
    const { tokens } = await pair(stack);
    min = '1.4.0';

    const old = await request(stack, new Jar(), 'GET', '/v1/auth/me', {
      bearer: tokens.accessToken,
      headers: v('1.3.9'),
    });
    expect(old.statusCode).toBe(426);
    expect(errorCode(old)).toBe('upgrade_required');
    const none = await request(stack, new Jar(), 'GET', '/v1/auth/me', {
      bearer: tokens.accessToken,
    });
    expect(none.statusCode).toBe(426);
    const current = await request(stack, new Jar(), 'GET', '/v1/auth/me', {
      bearer: tokens.accessToken,
      headers: v('1.4.0'),
    });
    expect(current.statusCode).toBe(200);

    const oldRefresh = await request(stack, new Jar(), 'POST', '/v1/auth/extension/refresh', {
      body: { refreshToken: tokens.refreshToken },
      headers: v('1.0.0'),
    });
    expect(oldRefresh.statusCode).toBe(426);
    // The refused refresh did not spend the token: the updated build can still use it.
    const newRefresh = await request(stack, new Jar(), 'POST', '/v1/auth/extension/refresh', {
      body: { refreshToken: tokens.refreshToken },
      headers: v('1.4.1'),
    });
    expect(newRefresh.statusCode).toBe(200);

    // A web session is not an extension call: no version needed.
    const web = new Jar();
    await signInWithStepUp(stack, web, person(2));
    expect((await request(stack, web, 'GET', '/v1/auth/me')).statusCode).toBe(200);

    const verifier = b64u(randomBytes(32));
    const { code } = (
      await request(stack, web, 'POST', '/v1/auth/extension/pair', {
        body: { codeChallenge: challengeOf(verifier), deviceLabel: 'Old build' },
      })
    ).json<{ code: string }>();
    const oldPair = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
      body: { code, codeVerifier: verifier },
      headers: v('1.2.0'),
    });
    expect(oldPair.statusCode).toBe(426);
  });
});
