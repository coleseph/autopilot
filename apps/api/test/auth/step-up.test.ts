import { STEP_UP_MAX_AGE_S } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../../src/auth/cookies';
import { stepUpGuard, type Grant } from '../../src/auth/step-up';
import { errorCode, Jar, makeStack, person, request, signIn, signInWithStepUp } from './flow';

const REVOKE_OTHERS = '/v1/auth/sessions/revoke-others'; // a real stepUp route

describe('truth table of design section 6 (AC 1)', () => {
  const now = 10_000;
  const grant = (over: Partial<Grant> = {}): Grant => ({
    sid: 's',
    userId: 'u',
    method: 'passkey',
    iat: now - 10,
    ...over,
  });
  const guard = (over: Partial<Parameters<typeof stepUpGuard>[0]>) =>
    stepUpGuard({ nowS: now, authTime: now - 10, sid: 's', grant: grant(), ...over });

  it.each([
    ['stale auth_time', { authTime: now - STEP_UP_MAX_AGE_S - 1 }, 'required'],
    ['no auth_time', { authTime: undefined }, 'required'],
    ['no grant', { grant: undefined }, 'required'],
    ['grant for another sid', { grant: grant({ sid: 'other' }) }, 'grant_mismatch'],
    ['stale grant', { grant: grant({ iat: now - STEP_UP_MAX_AGE_S - 1 }) }, 'required'],
    ['fresh auth_time and grant', {}, 'pass'],
    ['grant exactly at the limit', { grant: grant({ iat: now - STEP_UP_MAX_AGE_S }) }, 'pass'],
  ] as const)('%s -> %s', (_name, over, expected) => {
    expect(guard(over)).toBe(expected);
  });
});

describe('step-up end to end', () => {
  it('a plain sign-in does not pass a stepUp route: 403 step_up_required', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signIn(stack, jar, person(), 'passkey');
    const res = await request(stack, jar, 'POST', REVOKE_OTHERS);
    expect(res.statusCode).toBe(403);
    expect(errorCode(res)).toBe('step_up_required');
  });

  it('maxAge=0 re-auth via magic link without a TOTP verify does not pass a stepUp route (AC 1)', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signIn(stack, jar, person(), 'magic_auth');
    const re = await signIn(stack, jar, person(), 'magic_auth', { stepUp: true });
    expect(re.json<{ status: string }>().status).toBe('totp_required');
    expect(stack.auth.provider.lastAuthorization?.maxAgeZero).toBe(true);
    const res = await request(stack, jar, 'POST', REVOKE_OTHERS);
    expect(errorCode(res)).toBe('step_up_required');
  });

  it('magic-link re-auth plus a correct TOTP code passes; a wrong code does not', async () => {
    const stack = await makeStack();
    stack.auth.provider.factors.set(person().idp, [{ id: 'totp-1' }]);
    const jar = new Jar();
    await signIn(stack, jar, person(), 'magic_auth');
    await signIn(stack, jar, person(), 'magic_auth', { stepUp: true });
    const ch = await request(stack, jar, 'POST', '/v1/auth/step-up/challenge');
    const { challengeId } = ch.json<{ challengeId: string }>();
    const bad = await request(stack, jar, 'POST', '/v1/auth/step-up/verify', {
      body: { challengeId, code: '000000' },
    });
    expect(bad.statusCode).toBe(400);
    expect(errorCode(await request(stack, jar, 'POST', REVOKE_OTHERS))).toBe('step_up_required');
    const ok = await request(stack, jar, 'POST', '/v1/auth/step-up/verify', {
      body: { challengeId, code: '123456' },
    });
    expect(ok.statusCode).toBe(200);
    expect((await request(stack, jar, 'POST', REVOKE_OTHERS)).statusCode).toBe(200);
  });

  it('passkey re-auth passes without TOTP', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signInWithStepUp(stack, jar, person());
    expect((await request(stack, jar, 'POST', REVOKE_OTHERS)).statusCode).toBe(200);
  });

  it('a user with no passkey and no TOTP gets enroll_factor', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signIn(stack, jar, person(), 'magic_auth');
    await signIn(stack, jar, person(), 'magic_auth', { stepUp: true });
    const res = await request(stack, jar, 'POST', '/v1/auth/step-up/challenge');
    expect(res.statusCode).toBe(403);
    expect(
      res.json<{ error: { code: string; details: { code: string }[] } }>().error,
    ).toMatchObject({
      code: 'step_up_required',
      details: [{ code: 'enroll_factor' }],
    });
  });

  it('the grant expires after five minutes', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signInWithStepUp(stack, jar, person());
    stack.auth.advance((STEP_UP_MAX_AGE_S + 1) * 1000);
    expect(errorCode(await request(stack, jar, 'POST', REVOKE_OTHERS))).toBe('step_up_required');
  });

  it('a grant cookie replayed on another session fails and audits grant_mismatch', async () => {
    const stack = await makeStack();
    const victim = new Jar();
    await signInWithStepUp(stack, victim, person());
    const attacker = new Jar();
    await signIn(stack, attacker, person(), 'passkey'); // same account, different session id
    attacker.cookies.set(COOKIE.stepUp, victim.get(COOKIE.stepUp) ?? '');
    const res = await request(stack, attacker, 'POST', REVOKE_OTHERS);
    expect(errorCode(res)).toBe('step_up_required');
    await new Promise<void>((r) => setImmediate(r));
    expect(stack.auth.audit.events.some((e) => e.name === 'auth.step_up.grant_mismatch')).toBe(
      true,
    );
  });

  it('a challenge is bound to its session and allows five attempts', async () => {
    const stack = await makeStack();
    stack.auth.provider.factors.set(person().idp, [{ id: 'totp-1' }]);
    const a = new Jar();
    await signIn(stack, a, person(), 'magic_auth');
    const { challengeId } = (await request(stack, a, 'POST', '/v1/auth/step-up/challenge')).json<{
      challengeId: string;
    }>();
    const b = new Jar();
    await signIn(stack, b, person(), 'magic_auth');
    const stolen = await request(stack, b, 'POST', '/v1/auth/step-up/verify', {
      body: { challengeId, code: '123456' },
    });
    expect(stolen.statusCode).toBe(400);
    for (let i = 0; i < 5; i++) {
      await request(stack, a, 'POST', '/v1/auth/step-up/verify', {
        body: { challengeId, code: '000000' },
      });
    }
    const sixth = await request(stack, a, 'POST', '/v1/auth/step-up/verify', {
      body: { challengeId, code: '123456' },
    });
    expect(sixth.statusCode).toBe(400); // even the right code fails once attempts are used up
  });

  it('step-up is refused for a different user than the one who started it', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signIn(stack, jar, person(1), 'passkey');
    const res = await signIn(stack, jar, person(2), 'passkey', { stepUp: true });
    expect(res.statusCode).toBe(400);
  });
});
