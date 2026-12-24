/**
 * T-901 part 1: mobile pairing, tokens and the device-bound refresh (docs/design/T-901.md T1-T7).
 * Mirrors extension.test.ts, plus the refresh proof (T2b) and audience separation (T4).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { MOBILE_ACCESS_TTL_S } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { signJwt } from '../../src/auth/jwt';
import { MOBILE_KIND, refreshMobile } from '../../src/auth/mobile-tokens';
import { revokePairedDevice } from '../../src/auth/pairing-tokens';
import { NO_FLOORS, type Floors } from '../../src/auth/not-before';
import { EXTENSION_AUDIENCE, MOBILE_AUDIENCE } from '../../src/auth/services';
import { MOBILE_REDIRECT_URI } from '../auth-helpers';
import { errorCode, Jar, makeStack, person, request, signIn, signInWithStepUp } from './flow';
import {
  b64u,
  challengeOf,
  HTU,
  ISSUER,
  newDevice,
  proofWith,
  claimsAt,
  proof,
  refresh,
  refreshWith,
  startCode,
  pairPhone,
  me,
  athOf,
  audits,
  type Tokens,
} from './mobile-flow';

describe('T-901 mobile pairing (PKCE, single use, fresh sign-in)', () => {
  it('pairs with a fresh sign-in and the token resolves to the mobile audience', async () => {
    const stack = await makeStack();
    const { tokens } = await pairPhone(stack);
    expect(tokens.refreshToken.startsWith('ap_mrt_')).toBe(true);
    expect(tokens.expiresIn).toBe(MOBILE_ACCESS_TTL_S);
    const res = await me(stack, tokens.accessToken);
    expect(res.statusCode).toBe(200);
    expect(res.json<{ audience: string }>().audience).toBe('mobile');
    expect(audits(stack, 'auth.mobile.paired')).toHaveLength(1);
  });

  it('needs a sign-in no older than 300 s: 299 s passes, 301 s is told to re-authenticate', async () => {
    const stack = await makeStack();
    const web = new Jar();
    await signIn(stack, web, person(), 'passkey');
    stack.auth.advance(299_000);
    expect((await startCode(stack, web, b64u(randomBytes(32)))).statusCode).toBe(200);
    stack.auth.advance(2_000);
    const stale = await startCode(stack, web, b64u(randomBytes(32)));
    expect(stale.statusCode).toBe(403);
    expect(errorCode(stale)).toBe('step_up_required');
    expect(stale.json<{ error: { details?: { code: string }[] } }>().error.details).toEqual([
      expect.objectContaining({ code: 'reauth' }),
    ]);
  });

  it('refuses a redirect that is not an exact configured app link', async () => {
    const stack = await makeStack();
    const web = new Jar();
    await signIn(stack, web, person(), 'passkey');
    for (const redirectUri of [`${MOBILE_REDIRECT_URI}/x`, 'https://evil.test/m/callback']) {
      const res = await request(stack, web, 'POST', '/v1/auth/mobile/pair/start', {
        body: { codeChallenge: 'A'.repeat(43), redirectUri, deviceLabel: 'p' },
      });
      expect(res.statusCode).toBe(400);
    }
    // A custom scheme never even parses.
    const scheme = await request(stack, web, 'POST', '/v1/auth/mobile/pair/start', {
      body: { codeChallenge: 'A'.repeat(43), redirectUri: 'autopilot://cb', deviceLabel: 'p' },
    });
    expect(scheme.statusCode).toBe(400);
  });

  it('with no configured app links, mobile pairing is off', async () => {
    const stack = await makeStack({}, { mobileRedirectUris: [] });
    const web = new Jar();
    await signIn(stack, web, person(), 'passkey');
    expect((await startCode(stack, web, b64u(randomBytes(32)))).statusCode).toBe(400);
  });

  it('a replayed pairing code revokes the pairing it created and audits code_reuse', async () => {
    const stack = await makeStack();
    const { tokens, code, verifier, device, installationId } = await pairPhone(stack);
    expect((await me(stack, tokens.accessToken)).statusCode).toBe(200);
    const replay = await request(stack, new Jar(), 'POST', '/v1/auth/mobile/token', {
      body: { code, codeVerifier: verifier, installationId, devicePublicJwk: device.jwk },
    });
    expect(replay.statusCode).toBe(400);
    expect((await me(stack, tokens.accessToken)).statusCode).toBe(401);
    expect((await refreshWith(stack, device, tokens.refreshToken)).statusCode).toBe(401);
    expect(audits(stack, 'auth.mobile.code_reuse')).toEqual([
      expect.objectContaining({ outcome: 'denied', detail: 'warning' }),
    ]);
  });

  it('a wrong verifier fails and burns the code', async () => {
    const stack = await makeStack();
    const web = new Jar();
    await signIn(stack, web, person(), 'passkey');
    const verifier = b64u(randomBytes(32));
    const { code } = (await startCode(stack, web, verifier)).json<{ code: string }>();
    const body = { code, installationId: randomUUID(), devicePublicJwk: newDevice().jwk };
    const bad = await request(stack, new Jar(), 'POST', '/v1/auth/mobile/token', {
      body: { ...body, codeVerifier: 'z'.repeat(43) },
    });
    expect(bad.statusCode).toBe(400);
    const good = await request(stack, new Jar(), 'POST', '/v1/auth/mobile/token', {
      body: { ...body, codeVerifier: verifier },
    });
    expect(good.statusCode).toBe(400);
  });

  it('an extension pairing code is not a mobile one, and a mobile code is not an extension one', async () => {
    const stack = await makeStack();
    const web = new Jar();
    await signInWithStepUp(stack, web, person());
    const verifier = b64u(randomBytes(32));
    const ext = await request(stack, web, 'POST', '/v1/auth/extension/pair', {
      body: { codeChallenge: challengeOf(verifier), deviceLabel: 'laptop' },
    });
    const asMobile = await request(stack, new Jar(), 'POST', '/v1/auth/mobile/token', {
      body: {
        code: ext.json<{ code: string }>().code,
        codeVerifier: verifier,
        installationId: randomUUID(),
        devicePublicJwk: newDevice().jwk,
      },
    });
    expect(asMobile.statusCode).toBe(400);
    const mobileCode = (await startCode(stack, web, verifier)).json<{ code: string }>().code;
    const asExtension = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
      body: { code: mobileCode, codeVerifier: verifier },
    });
    expect(asExtension.statusCode).toBe(400);
  });

  it('refuses a JWK carrying a private key or not on P-256, without consuming the code', async () => {
    const stack = await makeStack();
    const web = new Jar();
    await signIn(stack, web, person(), 'passkey');
    const verifier = b64u(randomBytes(32));
    const { code } = (await startCode(stack, web, verifier)).json<{ code: string }>();
    const device = newDevice();
    const exchange = (devicePublicJwk: object) =>
      request(stack, new Jar(), 'POST', '/v1/auth/mobile/token', {
        body: { code, codeVerifier: verifier, installationId: randomUUID(), devicePublicJwk },
      });
    const { d } = device.privateKey.export({ format: 'jwk' });
    expect((await exchange({ ...device.jwk, d })).statusCode).toBe(400);
    expect((await exchange({ ...device.jwk, crv: 'P-384' })).statusCode).toBe(400);
    // Well-formed but not a point on the curve.
    expect((await exchange({ ...device.jwk, y: 'A'.repeat(43) })).statusCode).toBe(400);
    expect((await exchange(device.jwk)).statusCode).toBe(200);
  });

  it('a re-pair from the same install replaces the old pairing', async () => {
    const stack = await makeStack();
    const who = person();
    const first = await pairPhone(stack, who);
    const second = await pairPhone(stack, who, first.installationId);
    expect((await me(stack, first.tokens.accessToken)).statusCode).toBe(401);
    expect((await me(stack, second.tokens.accessToken)).statusCode).toBe(200);
    expect(audits(stack, 'auth.mobile.pairing_replaced')).toHaveLength(1);
  });
});

describe('T-901 device-bound refresh (T2b)', () => {
  it('a proof from the device key rotates; a late reuse of the old token revokes the family', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    const r1 = await refreshWith(stack, device, tokens.refreshToken);
    expect(r1.statusCode).toBe(200);
    const next = r1.json<Tokens>();
    expect(audits(stack, 'auth.mobile_refresh')).toHaveLength(1);
    // The successor is used, so the family has two holders once the old token comes back (T-910:
    // with the successor unused, it would be a late retry instead).
    const r2 = await refreshWith(stack, device, next.refreshToken);
    expect(r2.statusCode).toBe(200);
    const latest = r2.json<Tokens>();
    stack.auth.advance(11_000);
    const reuse = await refreshWith(stack, device, tokens.refreshToken);
    expect(reuse.statusCode).toBe(401);
    expect(audits(stack, 'auth.mobile.refresh_reuse')).toEqual([
      expect.objectContaining({ outcome: 'denied', detail: 'warning' }),
    ]);
    expect((await refreshWith(stack, device, latest.refreshToken)).statusCode).toBe(401);
    expect((await me(stack, latest.accessToken)).statusCode).toBe(401);
  });

  it('a stolen refresh token with no proof, or a proof from another key, is refused and the token survives', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    expect((await refresh(stack, tokens.refreshToken)).statusCode).toBe(401);
    expect((await refreshWith(stack, newDevice(), tokens.refreshToken)).statusCode).toBe(401);
    expect(audits(stack, 'auth.mobile.proof_invalid').map((e) => e.detail)).toEqual([
      'malformed',
      'signature',
    ]);
    // Neither attempt consumed or rotated anything: the phone's own refresh still works.
    expect(audits(stack, 'auth.mobile.refresh_reuse')).toEqual([]);
    expect((await refreshWith(stack, device, tokens.refreshToken)).statusCode).toBe(200);
  });

  it('refuses the wrong htm or htu, an iat 61 s off either way, and a header naming a key', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    const nowS = Math.floor(stack.auth.now() / 1000);
    const cases: [string, string][] = [
      [proof(stack, device, tokens.refreshToken, { htm: 'GET' }), 'htm'],
      [proof(stack, device, tokens.refreshToken, { htu: `${HTU}?x=1` }), 'htu'],
      [
        proof(stack, device, tokens.refreshToken, {
          htu: 'https://evil.test/v1/auth/mobile/refresh',
        }),
        'htu',
      ],
      [proof(stack, device, tokens.refreshToken, { iat: nowS - 61 }), 'iat'],
      [proof(stack, device, tokens.refreshToken, { iat: nowS + 61 }), 'iat'],
      [
        proofWith(device.privateKey, claimsAt(stack, { ath: athOf(tokens.refreshToken) }), {
          typ: 'dpop+jwt',
          alg: 'ES256',
          jwk: newDevice().jwk,
        }),
        'header',
      ],
      [
        proofWith(device.privateKey, claimsAt(stack, { ath: athOf(tokens.refreshToken) }), {
          typ: 'JWT',
          alg: 'ES256',
        }),
        'header',
      ],
      [
        proofWith(device.privateKey, claimsAt(stack, { ath: athOf(tokens.refreshToken) }), {
          typ: 'dpop+jwt',
          alg: 'none',
        }),
        'header',
      ],
    ];
    for (const [p] of cases)
      expect((await refresh(stack, tokens.refreshToken, p)).statusCode).toBe(401);
    expect(audits(stack, 'auth.mobile.proof_invalid').map((e) => e.detail)).toEqual(
      cases.map(([, reason]) => reason),
    );
    // iat 60 s off is still inside the window.
    expect(
      (
        await refresh(
          stack,
          tokens.refreshToken,
          proof(stack, device, tokens.refreshToken, { iat: nowS - 60 }),
        )
      ).statusCode,
    ).toBe(200);
  });

  it('a replayed proof jti is refused and audited, and the token survives', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    const jti = b64u(randomBytes(16));
    const r1 = await refresh(
      stack,
      tokens.refreshToken,
      proof(stack, device, tokens.refreshToken, { jti }),
    );
    expect(r1.statusCode).toBe(200);
    const next = r1.json<Tokens>();
    const again = proof(stack, device, next.refreshToken, { jti });
    expect((await refresh(stack, next.refreshToken, again)).statusCode).toBe(401);
    expect(audits(stack, 'auth.mobile.proof_replay')).toEqual([
      expect.objectContaining({ outcome: 'denied', detail: 'replay' }),
    ]);
    expect((await refreshWith(stack, device, next.refreshToken)).statusCode).toBe(200);
  });

  it('bad proofs are counted per pairing: past ten, even a good proof waits', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    // Called below the HTTP layer: the route's own per-minute limit would answer 429 first.
    const s = stack.auth.services;
    for (let i = 0; i < 11; i++)
      await expect(refreshMobile(s, tokens.refreshToken, undefined, 't')).rejects.toMatchObject({
        code: 'unauthenticated',
      });
    await expect(
      refreshMobile(s, tokens.refreshToken, proof(stack, device, tokens.refreshToken), 't'),
    ).rejects.toMatchObject({ code: 'rate_limited' });
    expect(
      stack.auth.audit.events.some(
        (e) => e.name === 'auth.lockout' && e.detail?.startsWith('mobile_proof:'),
      ),
    ).toBe(true);
  });

  it('a KV failure while recording the jti fails closed and leaves the token as it was', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    const s = stack.auth.services;
    const real = stack.auth.kv.setNx.bind(stack.auth.kv);
    stack.auth.kv.setNx = (key, value, ttl) =>
      key.startsWith('dpop:') ? Promise.reject(new Error('kv down')) : real(key, value, ttl);
    await expect(
      refreshMobile(s, tokens.refreshToken, proof(stack, device, tokens.refreshToken), 't'),
    ).rejects.toThrow('kv down');
    expect(audits(stack, 'auth.mobile_refresh')).toEqual([]);
    stack.auth.kv.setNx = real;
    expect((await refreshWith(stack, device, tokens.refreshToken)).statusCode).toBe(200);
  });

  it('audits by reason only: no token, proof or key reaches an audit event', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    const p = proof(stack, newDevice(), tokens.refreshToken);
    await refresh(stack, tokens.refreshToken, p);
    const all = JSON.stringify(stack.auth.audit.events);
    for (const secret of [tokens.refreshToken, tokens.accessToken, p, device.jwk.x])
      expect(all).not.toContain(secret);
  });

  it('a refresh token works only at its own endpoint', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    const atExtension = await request(stack, new Jar(), 'POST', '/v1/auth/extension/refresh', {
      body: { refreshToken: tokens.refreshToken },
    });
    expect(atExtension.statusCode).toBe(401);
    // An extension-shaped token at the mobile endpoint never reaches the store.
    const extShaped = tokens.refreshToken.replace('ap_mrt_', 'ap_rt_');
    expect((await refreshWith(stack, device, extShaped)).statusCode).toBe(401);
    expect((await refreshWith(stack, device, tokens.refreshToken)).statusCode).toBe(200);
  });
});

describe('T-901 audience separation and revoke (T4, T5)', () => {
  it('a mobile token is refused on routes that do not list mobile', async () => {
    const stack = await makeStack();
    const { tokens } = await pairPhone(stack);
    // Web Push stays web only (T-934 adds the app's own push route).
    const web = await request(stack, new Jar(), 'GET', '/v1/notifications/vapid-public-key', {
      bearer: tokens.accessToken,
    });
    expect(web.statusCode).toBe(403);
    const ext = await request(stack, new Jar(), 'POST', '/v1/jobs/save', {
      bearer: tokens.accessToken,
      body: {},
    });
    expect(ext.statusCode).toBe(403);
  });

  it('a token verifies only as the audience whose aud and iss it carries', async () => {
    const stack = await makeStack();
    const { tokens } = await pairPhone(stack);
    const payload = JSON.parse(
      Buffer.from(tokens.accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    expect(payload).toMatchObject({ aud: MOBILE_AUDIENCE, iss: `${ISSUER}/mobile` });
    // Our own key, but crossed claims: neither the mobile nor the extension check accepts it.
    for (const crossed of [
      { aud: MOBILE_AUDIENCE, iss: ISSUER },
      { aud: EXTENSION_AUDIENCE, iss: `${ISSUER}/mobile` },
    ]) {
      const forged = await signJwt(stack.auth.signer, { ...payload, ...crossed });
      expect((await me(stack, forged)).statusCode).toBe(401);
    }
  });

  it('a mobile bearer with a session cookie is refused', async () => {
    const stack = await makeStack();
    const { tokens, web } = await pairPhone(stack);
    const res = await request(stack, web, 'GET', '/v1/auth/me', { bearer: tokens.accessToken });
    expect(res.statusCode).toBe(401);
  });

  it('revoking the phone stops its access token at once', async () => {
    const stack = await makeStack();
    const { tokens } = await pairPhone(stack);
    const pid = (
      JSON.parse(
        Buffer.from(tokens.accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
      ) as { pid: string }
    ).pid;
    const userId = (await me(stack, tokens.accessToken)).json<{ userId: string }>().userId;
    expect(await revokePairedDevice(stack.auth.services, [MOBILE_KIND], userId, pid, 't')).toBe(
      true,
    );
    stack.auth.advance(1_000);
    expect((await me(stack, tokens.accessToken)).statusCode).toBe(401);
    expect(audits(stack, 'auth.mobile.revoked')).toHaveLength(1);
  });

  it('a revoke that only reaches the store stops the token within 30 s (the active cache)', async () => {
    const stack = await makeStack();
    const { tokens } = await pairPhone(stack);
    const { userId } = (await me(stack, tokens.accessToken)).json<{ userId: string }>();
    const pid = stack.auth.pairings.rows.find((r) => r.userId === userId)?.pairingId ?? '';
    await stack.auth.pairings.revoke(userId, pid);
    stack.auth.advance(31_000);
    expect((await me(stack, tokens.accessToken)).statusCode).toBe(401);
  });

  it('the pairings floor stops mobile tokens issued before it', async () => {
    let floors: Floors = NO_FLOORS;
    const stack = await makeStack({}, { floors: () => Promise.resolve(floors) });
    const { tokens, device } = await pairPhone(stack);
    expect((await me(stack, tokens.accessToken)).statusCode).toBe(200);
    stack.auth.advance(2_000);
    floors = { ...NO_FLOORS, pairings: Math.floor(stack.auth.now() / 1000) };
    expect((await me(stack, tokens.accessToken)).statusCode).toBe(401);
    expect((await refreshWith(stack, device, tokens.refreshToken)).statusCode).toBe(401);
  });
});
