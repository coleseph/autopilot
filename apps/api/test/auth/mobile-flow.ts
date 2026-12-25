/** Shared helpers for the T-901 mobile tests: a simulated phone, its pairing and refresh proofs. */
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
  type KeyObject,
} from 'node:crypto';
import { expect } from 'vitest';
import { MOBILE_REDIRECT_URI } from '../auth-helpers';
import { Jar, person, request, signIn, type Person, type Stack } from './flow';

export const b64u = (b: Buffer) => b.toString('base64url');
export const enc = (o: unknown) => b64u(Buffer.from(JSON.stringify(o)));
export const challengeOf = (verifier: string) =>
  b64u(createHash('sha256').update(verifier).digest());
export const HTU = 'https://api.autopilot.test/v1/auth/mobile/refresh';
export const ISSUER = 'https://api.autopilot.test';

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface Device {
  readonly privateKey: KeyObject;
  readonly jwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string };
}

/** A phone's hardware key, simulated: a P-256 pair whose private half never leaves the test. */
export function newDevice(): Device {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  return { privateKey, jwk: { kty: 'EC', crv: 'P-256', x: x ?? '', y: y ?? '' } };
}

export function proofWith(
  key: KeyObject,
  claims: Record<string, unknown>,
  header: Record<string, unknown> = { typ: 'dpop+jwt', alg: 'ES256' },
): string {
  const h = enc(header);
  const b = enc(claims);
  const sig = sign('sha256', Buffer.from(`${h}.${b}`), { key, dsaEncoding: 'ieee-p1363' });
  return `${h}.${b}.${b64u(sig)}`;
}

export const claimsAt = (stack: Stack, over: Record<string, unknown> = {}) => ({
  jti: b64u(randomBytes(16)),
  htm: 'POST',
  htu: HTU,
  iat: Math.floor(stack.auth.now() / 1000),
  ...over,
});

/** The proof's `ath` (T-910): base64url SHA-256 of the refresh token it is sent with. */
export const athOf = (token: string) => b64u(createHash('sha256').update(token).digest());

/** A valid proof for refreshing `token`; `over` replaces claims, and `ath: undefined` drops it. */
export const proof = (
  stack: Stack,
  device: Device,
  token: string,
  over: Record<string, unknown> = {},
) => {
  const claims: Record<string, unknown> = claimsAt(stack, { ath: athOf(token), ...over });
  if (claims['ath'] === undefined) delete claims['ath'];
  return proofWith(device.privateKey, claims);
};

/** A refresh with a fresh, valid proof from `device` for `token`. */
export const refreshWith = (stack: Stack, device: Device, token: string) =>
  refresh(stack, token, proof(stack, device, token));

export const refresh = (stack: Stack, token: string, dpop?: string) =>
  request(stack, new Jar(), 'POST', '/v1/auth/mobile/refresh', {
    body: { refreshToken: token },
    ...(dpop === undefined ? {} : { headers: { dpop } }),
  });

export async function startCode(stack: Stack, web: Jar, verifier: string) {
  return request(stack, web, 'POST', '/v1/auth/mobile/pair/start', {
    body: {
      codeChallenge: challengeOf(verifier),
      redirectUri: MOBILE_REDIRECT_URI,
      deviceLabel: 'iPhone',
    },
  });
}

/** Pair a phone through the full flow: a fresh web sign-in approves, the app exchanges. */
export async function pairPhone(
  stack: Stack,
  who = person(),
  installationId = randomUUID(),
  platform?: 'ios' | 'android',
) {
  const web = new Jar();
  await signIn(stack, web, who, 'passkey');
  const verifier = b64u(randomBytes(32));
  const start = await startCode(stack, web, verifier);
  expect(start.statusCode).toBe(200);
  const { code } = start.json<{ code: string }>();
  const device = newDevice();
  const ex = await request(stack, new Jar(), 'POST', '/v1/auth/mobile/token', {
    body: {
      code,
      codeVerifier: verifier,
      installationId,
      devicePublicJwk: device.jwk,
      ...(platform ? { platform } : {}),
    },
  });
  expect(ex.statusCode).toBe(200);
  return { tokens: ex.json<Tokens>(), device, code, verifier, web, installationId };
}

export const me = (stack: Stack, bearer: string) =>
  request(stack, new Jar(), 'GET', '/v1/auth/me', { bearer });

export const audits = (stack: Stack, name: string) =>
  stack.auth.audit.events.filter((e) => e.name === name);

/** T-901 part 2: the step-up flow, for the tests that need a grant. */
export const startTicket = async (stack: Stack, tokens: Tokens, verifier: string) => {
  const res = await request(stack, new Jar(), 'POST', '/v1/auth/mobile/step-up/start', {
    bearer: tokens.accessToken,
    body: { codeChallenge: challengeOf(verifier) },
  });
  expect(res.statusCode).toBe(200);
  const { url, expiresIn } = res.json<{ url: string; expiresIn: number }>();
  expect(expiresIn).toBe(120);
  const u = new URL(url);
  expect(u.pathname).toBe('/m/step-up');
  // T-902: only in the fragment, never the query the web server would log.
  expect(u.search).toBe('');
  return new URLSearchParams(u.hash.slice(1)).get('t') ?? '';
};

/** The browser part: step up on the web, then trade the ticket for a code. */
export const completeInBrowser = (stack: Stack, web: Jar, ticket: string) =>
  request(stack, web, 'POST', '/v1/auth/mobile/step-up/complete', {
    body: { ticket, redirectUri: MOBILE_REDIRECT_URI },
  });

export const stepUpWeb = (stack: Stack, web: Jar, who: Person) =>
  signIn(stack, web, who, 'passkey', { stepUp: true });

export const exchange = (stack: Stack, tokens: Tokens, code: string, codeVerifier: string) =>
  request(stack, new Jar(), 'POST', '/v1/auth/mobile/step-up', {
    bearer: tokens.accessToken,
    body: { code, codeVerifier },
  });

/** The whole flow for one phone; returns the grant. */
export async function stepUpPhone(
  stack: Stack,
  who: Person,
  tokens: Tokens,
  web: Jar,
): Promise<string> {
  const verifier = b64u(randomBytes(32));
  const ticket = await startTicket(stack, tokens, verifier);
  await stepUpWeb(stack, web, who);
  const done = await completeInBrowser(stack, web, ticket);
  expect(done.statusCode).toBe(200);
  const res = await exchange(stack, tokens, done.json<{ code: string }>().code, verifier);
  expect(res.statusCode).toBe(200);
  return res.json<{ grant: string }>().grant;
}
