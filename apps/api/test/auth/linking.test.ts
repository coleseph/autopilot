import { describe, expect, it } from 'vitest';
import { decideLink } from '../../src/auth/linking';
import type { SignInResult } from '../../src/auth/types';
import { errorCode, Jar, makeStack, person, request, signIn } from './flow';

const base = (over: Partial<SignInResult>): SignInResult =>
  ({
    user: { id: 'u', email: 'a@example.test', emailVerified: true },
    session: { sid: 's', authMethod: 'magic_auth' },
    sealedSession: 'x',
    ...over,
  }) as unknown as SignInResult;

describe('decideLink', () => {
  it('no linked identity: none', () => {
    expect(decideLink(base({}))).toEqual({ kind: 'none' });
  });
  it('verified on both sides: pending confirmation', () => {
    const r = base({ linkedIdentity: { provider: 'google', sub: 'g1', emailVerified: true } });
    expect(decideLink(r)).toEqual({ kind: 'pending_confirmation' });
  });
  it('unverified linked email: refuse', () => {
    const r = base({ linkedIdentity: { provider: 'google', sub: 'g1', emailVerified: false } });
    expect(decideLink(r)).toEqual({ kind: 'refuse', reason: 'unverified_email' });
  });
});

const GOOGLE = { provider: 'google' as const, sub: 'g-1', emailVerified: true };

describe('account linking end to end', () => {
  it('a pending link blocks every non-auth route with 403 until confirmed', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    const res = await signIn(stack, jar, person(), 'magic_auth', { linkedIdentity: GOOGLE });
    expect(res.json<{ status: string }>().status).toBe('link_pending');
    const blocked = await request(stack, jar, 'GET', '/v1/widgets');
    expect(blocked.statusCode).toBe(403);
    const me = await request(stack, jar, 'GET', '/v1/auth/me');
    expect(me.statusCode).toBe(200);
  });

  it('confirming needs step-up', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signIn(stack, jar, person(), 'magic_auth', { linkedIdentity: GOOGLE });
    const res = await request(stack, jar, 'POST', '/v1/auth/link/confirm');
    expect(res.statusCode).toBe(403);
    expect(errorCode(res)).toBe('step_up_required');
  });

  it('decline clears the pending flag and audits it', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signIn(stack, jar, person(), 'magic_auth', { linkedIdentity: GOOGLE });
    const res = await request(stack, jar, 'POST', '/v1/auth/link/decline');
    expect(res.statusCode).toBe(200);
    expect(stack.auth.audit.events.some((e) => e.name === 'auth.link.declined')).toBe(true);
  });

  it('a linked identity with an unverified email is refused at the callback', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    const res = await signIn(stack, jar, person(), 'magic_auth', {
      linkedIdentity: { ...GOOGLE, emailVerified: false },
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(jar.get('__Host-ap_session')).toBeUndefined();
  });
});

describe('malformed cookies', () => {
  it('a bad percent-escape is skipped, not a 500', async () => {
    const stack = await makeStack();
    const res = await stack.app.inject({
      method: 'GET',
      url: '/v1/widgets',
      headers: { cookie: '__Host-ap_session=%E0; other=%zz' },
    });
    expect(res.statusCode).toBe(401);
    const { parseCookies } = await import('../../src/auth/cookies');
    expect(parseCookies('a=%E0; b=ok')).toEqual({ b: 'ok' });
    const evil = parseCookies('__proto__=x; polluted=1');
    expect(Object.getPrototypeOf(evil)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });
});
