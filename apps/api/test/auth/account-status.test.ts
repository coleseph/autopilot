/**
 * T-810 findings (journey 4): the account's status is read on every authenticated request.
 *
 * - A user in the deletion grace period (`pending_deletion`, T-210 section 3.1) reaches only the
 *   routes on PENDING_DELETION_ROUTE_IDS; every other route answers 403 `pending_deletion`, and the
 *   refusal is audited at most once per session.
 * - A session or extension token whose user row is gone (the deletion engine ran) answers 401;
 *   the provider session is revoked and the session cookies cleared.
 */
import { createHash, randomBytes } from 'node:crypto';
import { PENDING_DELETION_ROUTE_IDS } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../../src/auth/cookies';
import type { MemoryIdentities } from '../../src/auth/memory-stores';
import { errorCode, Jar, makeStack, person, request, signInWithStepUp, type Stack } from './flow';
import { pairPhone } from './mobile-flow';

const b64u = (b: Buffer) => b.toString('base64url');

async function signedIn(stack: Stack, n = 1) {
  const jar = new Jar();
  await signInWithStepUp(stack, jar, person(n));
  const me = await request(stack, jar, 'GET', '/v1/auth/me');
  return { jar, userId: me.json<{ userId: string }>().userId };
}

async function pair(stack: Stack, jar: Jar) {
  const verifier = b64u(randomBytes(32));
  const challenge = b64u(createHash('sha256').update(verifier).digest());
  const res = await request(stack, jar, 'POST', '/v1/auth/extension/pair', {
    body: { codeChallenge: challenge, deviceLabel: 'Laptop' },
  });
  const { code } = res.json<{ code: string }>();
  const ex = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
    body: { code, codeVerifier: verifier },
  });
  return ex.json<{ accessToken: string }>().accessToken;
}

const identities = (stack: Stack): MemoryIdentities => stack.auth.identities;
const refusals = (stack: Stack) =>
  stack.auth.audit.events.filter((e) => e.name === 'auth.account.pending_deletion_refused');

describe('a user in the deletion grace period', () => {
  it('reaches the status, cancel and auth routes, and nothing else (403 pending_deletion)', async () => {
    const stack = await makeStack();
    const { jar, userId } = await signedIn(stack);
    identities(stack).status.set(userId, 'pending_deletion');
    expect((await request(stack, jar, 'GET', '/v1/auth/me')).statusCode).toBe(200);
    expect((await request(stack, jar, 'GET', '/v1/privacy/deletion')).statusCode).toBe(200);
    const refused = await request(stack, jar, 'GET', '/v1/widgets');
    expect(refused.statusCode).toBe(403);
    expect(errorCode(refused)).toBe('pending_deletion');
    expect(refused.json<{ error: { details?: unknown } }>().error.details).toBeUndefined();
    const write = await request(stack, jar, 'POST', '/v1/widgets', { body: { name: 'x' } });
    expect(write.statusCode).toBe(403);
    expect(errorCode(write)).toBe('pending_deletion');
  });

  it('audits the refusal once per session', async () => {
    const stack = await makeStack();
    const { jar, userId } = await signedIn(stack);
    const other = new Jar();
    await signInWithStepUp(stack, other, person(1));
    identities(stack).status.set(userId, 'pending_deletion');
    for (let i = 0; i < 3; i++) await request(stack, jar, 'GET', '/v1/widgets');
    expect(refusals(stack)).toHaveLength(1);
    expect(refusals(stack)[0]).toMatchObject({ userId, outcome: 'denied' });
    await request(stack, other, 'GET', '/v1/widgets');
    expect(refusals(stack), 'a second session is audited on its own').toHaveLength(2);
  });

  it('holds for an extension token too', async () => {
    const stack = await makeStack();
    const { jar, userId } = await signedIn(stack);
    const token = await pair(stack, jar);
    identities(stack).status.set(userId, 'pending_deletion');
    const res = await request(stack, new Jar(), 'POST', '/v1/widgets', {
      bearer: token,
      body: { name: 'x' },
    });
    expect(res.statusCode).toBe(403);
    expect(errorCode(res)).toBe('pending_deletion');
  });

  it('is back to normal once the request is cancelled', async () => {
    const stack = await makeStack();
    const { jar, userId } = await signedIn(stack);
    identities(stack).status.set(userId, 'pending_deletion');
    expect((await request(stack, jar, 'GET', '/v1/widgets')).statusCode).toBe(403);
    identities(stack).status.set(userId, 'active');
    expect((await request(stack, jar, 'GET', '/v1/widgets')).statusCode).toBe(200);
  });

  it('the allowlist is closed: only the status, cancel and auth routes the design names', () => {
    expect([...PENDING_DELETION_ROUTE_IDS].sort()).toEqual(
      [
        'auth.me',
        'auth.sign_out',
        'auth.step_up_challenge',
        'auth.step_up_verify',
        'auth.mobile_step_up_start',
        'auth.mobile_step_up_complete',
        'auth.mobile_step_up',
        'privacy.cancelDeletion',
        'privacy.deletionStatus',
      ].sort(),
    );
  });
});

describe('a session whose account is gone', () => {
  it('answers 401, revokes the provider session and clears the cookies', async () => {
    const stack = await makeStack();
    const { jar, userId } = await signedIn(stack);
    const live = new Set(stack.auth.provider.sessions.keys());
    identities(stack).deleted.add(userId);
    const res = await request(stack, jar, 'GET', '/v1/auth/me');
    expect(res.statusCode).toBe(401);
    expect(String(res.headers['set-cookie'])).toContain(`${COOKIE.session}=;`);
    const revoked = stack.auth.provider.revoked;
    expect(revoked).toHaveLength(1);
    expect(live.has(revoked[0] ?? '')).toBe(true);
    // The row is gone, so the event is recorded without a user id, against the session id.
    expect(stack.auth.audit.events).toContainEqual(
      expect.objectContaining({
        name: 'auth.session.account_gone',
        userId: null,
        subjectId: revoked[0],
      }),
    );
  });

  it('an extension token for it answers 401', async () => {
    const stack = await makeStack();
    const { jar, userId } = await signedIn(stack);
    const token = await pair(stack, jar);
    const ok = await request(stack, new Jar(), 'POST', '/v1/widgets', {
      bearer: token,
      body: { name: 'x' },
    });
    expect(ok.statusCode).toBe(200);
    identities(stack).deleted.add(userId);
    const res = await request(stack, new Jar(), 'POST', '/v1/widgets', {
      bearer: token,
      body: { name: 'x' },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('a phone (T-901) is held to the account status too', () => {
  it('answers 403 pending_deletion in the grace period and 401 once the account is gone', async () => {
    const stack = await makeStack();
    const { tokens, web } = await pairPhone(stack, person());
    const userId = (await request(stack, web, 'GET', '/v1/auth/me')).json<{ userId: string }>()
      .userId;
    const call = () =>
      // A mobile route that is not on the grace-period allowlist (T-906 opened profiles to the app).
      request(stack, new Jar(), 'GET', '/v1/profiles', { bearer: tokens.accessToken });
    expect((await call()).statusCode).toBe(200);
    identities(stack).status.set(userId, 'pending_deletion');
    const held = await call();
    expect(held.statusCode).toBe(403);
    expect(errorCode(held)).toBe('pending_deletion');
    identities(stack).status.set(userId, 'active');
    identities(stack).deleted.add(userId);
    expect((await call()).statusCode).toBe(401);
  });
});
