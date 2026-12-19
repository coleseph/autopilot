import { SESSION_ABSOLUTE_S, SESSION_IDLE_S } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../../src/auth/cookies';
import { errorCode, Jar, makeStack, person, request, signIn, signInWithStepUp } from './flow';

describe('sessions list and revoke (AC 2)', () => {
  it("lists only the caller's sessions and marks the current one", async () => {
    const stack = await makeStack();
    const a1 = new Jar();
    await signIn(stack, a1, person(1), 'passkey');
    const a2 = new Jar();
    await signIn(stack, a2, person(1), 'magic_auth');
    const b = new Jar();
    await signIn(stack, b, person(2), 'passkey');
    const res = await request(stack, a1, 'GET', '/v1/auth/sessions');
    const items = res.json<{
      items: { id: string; current: boolean; ipPrefix: string; device: string }[];
    }>().items;
    expect(items).toHaveLength(2);
    expect(items.filter((i) => i.current)).toHaveLength(1);
    expect(items.every((i) => /^\d+\.\d+\.\d+\.0\/24$|^unknown$/.test(i.ipPrefix))).toBe(true);
    expect(JSON.stringify(items)).not.toContain('person');
  });

  it('revoking a session ends it at the provider and clears the cookies', async () => {
    const stack = await makeStack();
    const a1 = new Jar();
    await signIn(stack, a1, person(1), 'passkey');
    const a2 = new Jar();
    await signIn(stack, a2, person(1), 'passkey');
    const list = await request(stack, a1, 'GET', '/v1/auth/sessions');
    const other = list
      .json<{ items: { id: string; current: boolean }[] }>()
      .items.find((i) => !i.current);
    const res = await request(stack, a1, 'DELETE', `/v1/auth/sessions/${other?.id ?? ''}`);
    expect(res.statusCode).toBe(200);
    expect(stack.auth.provider.revoked).toContain(other?.id);
    const after = await request(stack, a2, 'GET', '/v1/auth/me');
    expect(after.statusCode).toBe(401);
    expect(a2.get(COOKIE.session)).toBeUndefined(); // cookies cleared on the 401
  });

  it("another user's session id is 404, indistinguishable from a missing one", async () => {
    const stack = await makeStack();
    const a = new Jar();
    await signIn(stack, a, person(1), 'passkey');
    const b = new Jar();
    await signIn(stack, b, person(2), 'passkey');
    const bId = (await request(stack, b, 'GET', '/v1/auth/sessions')).json<{
      items: { id: string }[];
    }>().items[0]?.id;
    expect((await request(stack, a, 'DELETE', `/v1/auth/sessions/${bId ?? ''}`)).statusCode).toBe(
      404,
    );
    expect((await request(stack, a, 'DELETE', '/v1/auth/sessions/nope')).statusCode).toBe(404);
    expect(stack.auth.provider.revoked).toHaveLength(0);
  });

  it('revoke-others keeps the current session (needs step-up)', async () => {
    const stack = await makeStack();
    const a1 = new Jar();
    await signInWithStepUp(stack, a1, person(1));
    const a2 = new Jar();
    await signIn(stack, a2, person(1), 'passkey');
    const res = await request(stack, a1, 'POST', '/v1/auth/sessions/revoke-others');
    expect(res.json<{ revoked: number }>().revoked).toBe(2); // the step-up created a third session; a1's current is the newest
    expect((await request(stack, a1, 'GET', '/v1/auth/me')).statusCode).toBe(200);
    expect((await request(stack, a2, 'GET', '/v1/auth/me')).statusCode).toBe(401);
  });

  it('sign-out revokes at the provider, not just the cookie', async () => {
    const stack = await makeStack();
    const a = new Jar();
    await signIn(stack, a, person(1), 'passkey');
    const saved = a.clone();
    expect((await request(stack, a, 'POST', '/v1/auth/sign-out')).statusCode).toBe(200);
    expect((await request(stack, saved, 'GET', '/v1/auth/me')).statusCode).toBe(401); // a replayed cookie is dead
  });
});

describe('session policy (S2)', () => {
  it('rejects an idle session after 12 h even though the provider still accepts it', async () => {
    const stack = await makeStack();
    const a = new Jar();
    await signIn(stack, a, person(), 'passkey');
    stack.auth.advance((SESSION_IDLE_S + 60) * 1000);
    expect((await request(stack, a, 'GET', '/v1/auth/me')).statusCode).toBe(401);
    expect(stack.auth.audit.events.some((e) => e.name === 'auth.session.expired_idle')).toBe(true);
    expect(stack.auth.provider.revoked).toHaveLength(1);
  });

  it('keeps an active session alive past 12 h of wall time', async () => {
    const stack = await makeStack();
    const a = new Jar();
    await signIn(stack, a, person(), 'passkey');
    for (let i = 0; i < 4; i++) {
      stack.auth.advance(10 * 3600 * 1000);
      expect((await request(stack, a, 'GET', '/v1/auth/me')).statusCode).toBe(200);
    }
  });

  it('rejects a session after 30 days absolute, however active', async () => {
    const stack = await makeStack();
    const a = new Jar();
    await signIn(stack, a, person(), 'passkey');
    const tenHours = 10 * 3600 * 1000;
    for (let h = 10; h <= 710; h += 10) {
      stack.auth.advance(tenHours); // activity every 10 h keeps the idle clock fresh
      expect((await request(stack, a, 'GET', '/v1/auth/sessions')).statusCode).toBe(200);
    }
    stack.auth.advance(tenHours + 1000); // just past 30 days
    expect((await request(stack, a, 'GET', '/v1/auth/sessions')).statusCode).toBe(401);
    expect(SESSION_ABSOLUTE_S).toBe(30 * 24 * 3600);
    expect(stack.auth.audit.events.some((e) => e.name === 'auth.session.expired_absolute')).toBe(
      true,
    );
  });

  it('rotates the CSRF token after step-up', async () => {
    const stack = await makeStack();
    const a = new Jar();
    await signIn(stack, a, person(), 'passkey');
    const before = a.get(COOKIE.csrf);
    await signIn(stack, a, person(), 'passkey', { stepUp: true });
    expect(a.get(COOKIE.csrf)).not.toBe(before);
  });
});

describe('CSRF', () => {
  it('a state-changing web route without the matching token is 403; with it, ok', async () => {
    const stack = await makeStack();
    const a = new Jar();
    await signIn(stack, a, person(), 'passkey');
    const missing = await request(stack, a, 'POST', '/v1/auth/sign-out', { csrf: false });
    expect(missing.statusCode).toBe(403);
    const forged = await request(stack, a, 'POST', '/v1/auth/sign-out', {
      csrf: false,
      headers: { 'x-csrf-token': 'forged.value' },
    });
    expect(forged.statusCode).toBe(403);
    expect((await request(stack, a, 'POST', '/v1/auth/sign-out')).statusCode).toBe(200);
  });

  it('a CSRF token minted for another session is rejected', async () => {
    const stack = await makeStack();
    const a = new Jar();
    await signIn(stack, a, person(1), 'passkey');
    const b = new Jar();
    await signIn(stack, b, person(2), 'passkey');
    const res = await request(stack, a, 'POST', '/v1/auth/sign-out', {
      csrf: false,
      headers: { 'x-csrf-token': b.get(COOKIE.csrf) ?? '' },
    });
    expect(errorCode(res)).toBe('forbidden');
  });
});
