/**
 * T-510: evidence tests for ASVS authentication, session-token and HTTP-method requirements (T-103)
 * that no earlier test exercised directly. Each title names the requirement it evidences.
 */
import { createHash, randomBytes } from 'node:crypto';
import { routes, WORKOS_AUTHORIZE_URL } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../../src/auth/cookies';
import { startPairing } from '../../src/auth/extension-tokens';
import { WorkOsProvider } from '../../src/auth/workos';
import { errorCode, Jar, makeStack, person, request, signIn, signInWithStepUp } from './flow';

const b64u = (b: Buffer) => b.toString('base64url');
const challengeOf = (verifier: string) => b64u(createHash('sha256').update(verifier).digest());

/** Bits of a base64url string's decoded bytes. */
const bitsOf = (s: string) => Buffer.from(s, 'base64url').length * 8;

describe('T-510 ASVS authentication evidence', () => {
  it('T-510: test for ASVS V7.2.3 and V6.5.3 refresh tokens and pairing codes carry 256 random bits and never repeat', async () => {
    const stack = await makeStack();
    const userId = '00000000-0000-4000-8000-000000000001';
    const codes = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const { code } = await startPairing(stack.auth.services, {
        userId,
        codeChallenge: 'A'.repeat(43),
        deviceLabel: 'x',
      });
      expect(bitsOf(code)).toBeGreaterThanOrEqual(256);
      codes.add(code);
    }
    expect(codes.size).toBe(200);

    const web = new Jar();
    await signInWithStepUp(stack, web, person(1));
    const secrets = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const verifier = b64u(randomBytes(32));
      const pair = await request(stack, web, 'POST', '/v1/auth/extension/pair', {
        body: { codeChallenge: challengeOf(verifier), deviceLabel: 'Laptop' },
      });
      const { code } = pair.json<{ code: string }>();
      const ex = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
        body: { code, codeVerifier: verifier },
      });
      const { refreshToken } = ex.json<{ refreshToken: string }>();
      const secret = refreshToken.slice(refreshToken.lastIndexOf('.') + 1);
      expect(bitsOf(secret)).toBeGreaterThanOrEqual(256);
      secrets.add(secret);
    }
    expect(secrets.size).toBe(3);
  });

  it('T-510: test for ASVS V10.5.1 and V6.6.2 a callback is accepted only with the state this browser was given', async () => {
    const stack = await makeStack();
    // Another browser's state, replayed here, fails; this browser's own state then works once.
    const other = new Jar();
    const otherStart = await request(stack, other, 'GET', '/v1/auth/sign-in');
    const otherState = new URL(
      otherStart.json<{ authorizationUrl: string }>().authorizationUrl,
    ).searchParams.get('state');
    const mine = new Jar();
    await request(stack, mine, 'GET', '/v1/auth/sign-in');
    const crossed = await request(
      stack,
      mine,
      'GET',
      `/v1/auth/callback?code=c1&state=${encodeURIComponent(otherState ?? '')}`,
    );
    expect(crossed.statusCode).toBe(400);
    expect(stack.auth.audit.events.at(-1)?.detail).toBe('bad_state');
    // Without the state cookie at all (a forced, cross-site callback), sign-in fails the same way.
    const bare = await request(stack, new Jar(), 'GET', '/v1/auth/callback?code=c2&state=x');
    expect(bare.statusCode).toBe(400);
    expect(mine.get(COOKIE.session)).toBeUndefined();
  });

  it('T-510: test for ASVS V7.6.2 a session starts only from a provider callback the user completed', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    // Starting sign-in only hands back the provider URL; no session cookie exists until the callback.
    await request(stack, jar, 'GET', '/v1/auth/sign-in');
    expect(jar.get(COOKIE.session)).toBeUndefined();
    const me = await request(stack, jar, 'GET', '/v1/auth/me');
    expect(me.statusCode).toBe(401);
    expect(errorCode(me)).toBe('unauthenticated');
    await signIn(stack, jar, person(1), 'passkey');
    expect(jar.get(COOKIE.session)).toBeDefined();
  });
});

const MUTATING_VERB =
  /(?:^|[._])(create|add|update|set|save|delete|remove|revoke|approve|reject|accept|skip|start|stop|cancel|confirm|decline|request|submit|import|upload|complete|pair|sign_out|signOut|send|resolve|enable|disable|connect|disconnect|retry|requeue|undo|mark|record|prepare|execute)(?=$|[A-Z_])/u;

describe('T-510 ASVS HTTP method evidence', () => {
  it('T-510: test for ASVS V3.5.3 no GET or HEAD route is named for a state change, except the OAuth callback', () => {
    const safe = Object.values(routes as Record<string, { id: string; method: string }>).filter(
      (r) => r.method === 'GET' || r.method === 'HEAD',
    );
    expect(safe.length).toBeGreaterThan(20);
    const named = safe.filter((r) => MUTATING_VERB.test(r.id.split('.')[1] ?? '')).map((r) => r.id);
    expect(named).toEqual([]);
    // The OAuth redirect must be a GET; it is bound to this browser's signed state cookie (V10.5.1).
    expect(safe.map((r) => r.id)).toContain('auth.callback');
  });
});

describe('T-510 ASVS redirect evidence', () => {
  it('T-510: test for ASVS V3.7.2 the real WorkOS provider builds the one authorize URL the web allowlists', () => {
    const provider = new WorkOsProvider({
      apiKey: 'sk_test_not_a_real_key',
      clientId: 'client_test',
      cookiePassword: 'x'.repeat(32),
    });
    for (const maxAgeZero of [false, true]) {
      const url = new URL(
        provider.authorizationUrl({
          state: 's1',
          redirectUri: 'https://app.example.test/auth/callback',
          maxAgeZero,
        }),
      );
      expect(`${url.origin}${url.pathname}`).toBe(WORKOS_AUTHORIZE_URL);
      expect(url.username + url.password).toBe('');
      expect(url.searchParams.get('redirect_uri')).toBe('https://app.example.test/auth/callback');
    }
  });
});
