/**
 * T-901 part 2: mobile step-up through the system browser (docs/design/T-901.md section 2.1).
 * AC 3: a step-up grant works only for the pairing that asked for it and expires after 5 minutes.
 */
import { createHash, randomBytes } from 'node:crypto';
import { defineContract, MOBILE_STEP_UP_HEADER } from '@autopilot/contracts';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { defineRoute } from '../../src/routing/defineRoute';
import { createTestAuth, MOBILE_REDIRECT_URI, realResolver } from '../auth-helpers';
import { demoRoutes, testApp } from '../helpers';
import { errorCode, Jar, person, request, signIn, type Person, type Stack } from './flow';
import { audits, pairPhone, type Tokens } from './mobile-flow';

const b64u = (b: Buffer) => b.toString('base64url');
const challengeOf = (v: string) => b64u(createHash('sha256').update(v).digest());

/** A sensitive route open to web and mobile, as part 3's device revoke will be. */
const sensitive = defineContract({
  id: 'demo.sensitive',
  method: 'POST',
  path: '/v1/demo/sensitive',
  response: z.object({ ok: z.literal(true) }),
  auth: { kind: 'authenticated', audiences: ['web', 'mobile'] },
  stepUp: true,
});

async function makeStepUpStack(): Promise<Stack> {
  const auth = createTestAuth();
  const app = await testApp(
    { auth: auth.services, principals: realResolver(auth) },
    {
      extraRoutes: (a) => {
        demoRoutes(a);
        defineRoute(a, sensitive, { handler: () => Promise.resolve({ ok: true as const }) });
      },
    },
  );
  return { app, auth };
}

const startTicket = async (stack: Stack, tokens: Tokens, verifier: string) => {
  const res = await request(stack, new Jar(), 'POST', '/v1/auth/mobile/step-up/start', {
    bearer: tokens.accessToken,
    body: { codeChallenge: challengeOf(verifier) },
  });
  expect(res.statusCode).toBe(200);
  const { url, expiresIn } = res.json<{ url: string; expiresIn: number }>();
  expect(expiresIn).toBe(120);
  const u = new URL(url);
  expect(u.pathname).toBe('/m/step-up');
  return u.searchParams.get('t') ?? '';
};

/** The browser part: step up on the web, then trade the ticket for a code. */
const completeInBrowser = (stack: Stack, web: Jar, ticket: string) =>
  request(stack, web, 'POST', '/v1/auth/mobile/step-up/complete', {
    body: { ticket, redirectUri: MOBILE_REDIRECT_URI },
  });

const stepUpWeb = (stack: Stack, web: Jar, who: Person) =>
  signIn(stack, web, who, 'passkey', { stepUp: true });

const exchange = (stack: Stack, tokens: Tokens, code: string, codeVerifier: string) =>
  request(stack, new Jar(), 'POST', '/v1/auth/mobile/step-up', {
    bearer: tokens.accessToken,
    body: { code, codeVerifier },
  });

/** The whole flow for one phone; returns the grant. */
async function stepUpPhone(stack: Stack, who: Person, tokens: Tokens, web: Jar): Promise<string> {
  const verifier = b64u(randomBytes(32));
  const ticket = await startTicket(stack, tokens, verifier);
  await stepUpWeb(stack, web, who);
  const done = await completeInBrowser(stack, web, ticket);
  expect(done.statusCode).toBe(200);
  const res = await exchange(stack, tokens, done.json<{ code: string }>().code, verifier);
  expect(res.statusCode).toBe(200);
  return res.json<{ grant: string }>().grant;
}

const callSensitive = (stack: Stack, tokens: Tokens, grant?: string) =>
  request(stack, new Jar(), 'POST', '/v1/demo/sensitive', {
    bearer: tokens.accessToken,
    ...(grant === undefined ? {} : { headers: { [MOBILE_STEP_UP_HEADER]: grant } }),
  });

describe('T-901 mobile step-up (section 2.1)', () => {
  it('a phone steps up through the browser and its grant opens a step-up route', async () => {
    const stack = await makeStepUpStack();
    const who = person();
    const { tokens, web } = await pairPhone(stack, who);
    const denied = await callSensitive(stack, tokens);
    expect(denied.statusCode).toBe(403);
    expect(errorCode(denied)).toBe('step_up_required');
    const grant = await stepUpPhone(stack, who, tokens, web);
    expect((await callSensitive(stack, tokens, grant)).statusCode).toBe(200);
    expect(audits(stack, 'auth.mobile.step_up')).toEqual([
      expect.objectContaining({ outcome: 'ok', detail: 'passkey' }),
    ]);
  });

  it('a grant works only for the pairing that asked for it', async () => {
    const stack = await makeStepUpStack();
    const who = person();
    const phoneA = await pairPhone(stack, who);
    const phoneB = await pairPhone(stack, who);
    const grantA = await stepUpPhone(stack, who, phoneA.tokens, phoneA.web);
    const res = await callSensitive(stack, phoneB.tokens, grantA);
    expect(res.statusCode).toBe(403);
    expect(errorCode(res)).toBe('step_up_required');
    expect(audits(stack, 'auth.mobile.step_up_mismatch')).toEqual([
      expect.objectContaining({ outcome: 'denied', detail: 'grant' }),
    ]);
    // And phone A's grant still works for phone A.
    expect((await callSensitive(stack, phoneA.tokens, grantA)).statusCode).toBe(200);
  });

  it('a grant expires 5 minutes after the browser step-up: 299 s passes, 301 s does not', async () => {
    const stack = await makeStepUpStack();
    const who = person();
    const { tokens, web } = await pairPhone(stack, who);
    const grant = await stepUpPhone(stack, who, tokens, web);
    stack.auth.advance(299_000);
    expect((await callSensitive(stack, tokens, grant)).statusCode).toBe(200);
    stack.auth.advance(2_000);
    const late = await callSensitive(stack, tokens, grant);
    expect(late.statusCode).toBe(403);
    expect(errorCode(late)).toBe('step_up_required');
  });

  it('a web user other than the ticket owner gets no code, and the ticket is spent', async () => {
    const stack = await makeStepUpStack();
    const owner = person(1);
    const { tokens, web } = await pairPhone(stack, owner);
    const ticket = await startTicket(stack, tokens, b64u(randomBytes(32)));
    const intruder = new Jar();
    await signIn(stack, intruder, person(2), 'passkey');
    await stepUpWeb(stack, intruder, person(2));
    const res = await completeInBrowser(stack, intruder, ticket);
    expect(res.statusCode).toBe(403);
    expect(audits(stack, 'auth.mobile.step_up_mismatch')).toEqual([
      expect.objectContaining({ detail: 'other_user' }),
    ]);
    await stepUpWeb(stack, web, owner);
    expect((await completeInBrowser(stack, web, ticket)).statusCode).toBe(400);
  });

  it('the ticket, and the code, are single use; a wrong verifier spends the code', async () => {
    const stack = await makeStepUpStack();
    const who = person();
    const { tokens, web } = await pairPhone(stack, who);
    const verifier = b64u(randomBytes(32));
    const ticket = await startTicket(stack, tokens, verifier);
    await stepUpWeb(stack, web, who);
    const first = await completeInBrowser(stack, web, ticket);
    expect(first.statusCode).toBe(200);
    expect((await completeInBrowser(stack, web, ticket)).statusCode).toBe(400);
    const { code } = first.json<{ code: string }>();
    expect((await exchange(stack, tokens, code, 'z'.repeat(43))).statusCode).toBe(400);
    expect((await exchange(stack, tokens, code, verifier)).statusCode).toBe(400);
  });

  it('completing needs a fresh web step-up, and an allowed app link', async () => {
    const stack = await makeStepUpStack();
    const who = person();
    const { tokens, web } = await pairPhone(stack, who);
    const ticket = await startTicket(stack, tokens, b64u(randomBytes(32)));
    // Signed in but not stepped up: the route's own guard refuses.
    const noStepUp = await completeInBrowser(stack, web, ticket);
    expect(noStepUp.statusCode).toBe(403);
    expect(errorCode(noStepUp)).toBe('step_up_required');
    await stepUpWeb(stack, web, who);
    const badLink = await request(stack, web, 'POST', '/v1/auth/mobile/step-up/complete', {
      body: { ticket, redirectUri: 'https://evil.test/m/callback' },
    });
    expect(badLink.statusCode).toBe(400);
    // The guard and the link check ran before the ticket was taken, so it still works.
    expect((await completeInBrowser(stack, web, ticket)).statusCode).toBe(200);
  });

  it('a phone that pairs a code from another phone gets nothing', async () => {
    const stack = await makeStepUpStack();
    const who = person();
    const phoneA = await pairPhone(stack, who);
    const phoneB = await pairPhone(stack, who);
    const verifier = b64u(randomBytes(32));
    const ticket = await startTicket(stack, phoneA.tokens, verifier);
    await stepUpWeb(stack, phoneA.web, who);
    const { code } = (await completeInBrowser(stack, phoneA.web, ticket)).json<{ code: string }>();
    const res = await exchange(stack, phoneB.tokens, code, verifier);
    expect(res.statusCode).toBe(403);
    expect(audits(stack, 'auth.mobile.step_up_mismatch')).toEqual([
      expect.objectContaining({ detail: 'other_pairing' }),
    ]);
  });

  it('a grant is not an access token', async () => {
    const stack = await makeStepUpStack();
    const who = person();
    const { tokens, web } = await pairPhone(stack, who);
    const grant = await stepUpPhone(stack, who, tokens, web);
    const res = await request(stack, new Jar(), 'GET', '/v1/auth/me', { bearer: grant });
    expect(res.statusCode).toBe(401);
  });
});
