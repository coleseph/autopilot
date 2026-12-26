/**
 * T-965 part 2b: the employer sign-in and session (D1, D3), as T-103 section 4 does for web.
 * - The callback needs the signed state and a verified email, and a disabled account gets no
 *   session; every refusal is the same 400.
 * - Cookies are `__Host-ape_*`; the CSRF cookie is the only one scripts can read.
 * - Idle and absolute limits end the session at the provider, and sign-out needs the CSRF token.
 */
import { SESSION_ABSOLUTE_S, SESSION_IDLE_S } from '@autopilot/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { EMPLOYER_COOKIE } from '../src/employer/session';
import { Jar } from './auth/flow';
import {
  employerRequest,
  employerSignIn,
  makeEmployerStack,
  type EmployerStack,
} from './employer/stack';

const who = { idp: 'user_employer_7', email: 'Recruiter@Example.test' };

describe('T-965 employer session', () => {
  let stack: EmployerStack;
  afterEach(async () => {
    await stack.app.close();
  });
  const me = (jar: Jar) => employerRequest(stack, jar, 'GET', '/v1/employer/me');

  it('signs in with the employer client and sets only __Host-ape_ cookies', async () => {
    stack = await makeEmployerStack();
    const jar = new Jar();
    const res = await employerSignIn(stack, jar, who);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'signed_in' });
    const lines = [res.headers['set-cookie']]
      .flat()
      .filter((l): l is string => typeof l === 'string');
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const line of lines) {
      expect(line).toMatch(/^__Host-ape_/);
      expect(line).toContain('Secure');
      expect(line).toContain('Path=/');
      expect(line).not.toMatch(/Domain=/i);
      if (!line.startsWith(EMPLOYER_COOKIE.csrf)) expect(line).toContain('HttpOnly');
    }
    expect(stack.signIns).toEqual([
      expect.objectContaining({ providerSub: who.idp, email: who.email }),
    ]);
    expect((await me(jar)).statusCode).toBe(200);
  });

  it('refuses a missing or forged state, an unverified email and a disabled account alike', async () => {
    stack = await makeEmployerStack();
    const bad = await employerRequest(
      stack,
      new Jar(),
      'GET',
      '/v1/employer/auth/callback?code=x&state=forged',
    );
    expect(bad.statusCode).toBe(400);
    const unverified = await employerSignIn(stack, new Jar(), who, { emailVerified: false });
    expect(unverified.statusCode).toBe(400);
    expect(stack.signIns).toEqual([]);
    const jar = new Jar();
    await employerSignIn(stack, jar, who);
    stack.disabled.add(stack.users.get(who.idp) ?? '');
    const disabled = await employerSignIn(stack, new Jar(), who);
    expect(disabled.statusCode).toBe(400);
    expect(
      stack.warnings.flatMap((w) =>
        w['event'] === 'employer_sign_in_failed' ? [w['reason']] : [],
      ),
    ).toEqual(['bad_state', 'email_unverified', 'account_disabled']);
  });

  it('ends an idle session and a session past the absolute limit', async () => {
    stack = await makeEmployerStack();
    const idle = new Jar();
    await employerSignIn(stack, idle, who);
    stack.advance((SESSION_IDLE_S + 1) * 1000);
    expect((await me(idle)).statusCode).toBe(401);
    expect(idle.get(EMPLOYER_COOKIE.session)).toBeUndefined();
    expect(stack.provider.revoked.length).toBe(1);

    const busy = new Jar();
    await employerSignIn(stack, busy, who);
    for (let s = 0; s <= SESSION_ABSOLUTE_S; s += SESSION_IDLE_S - 60) {
      stack.advance((SESSION_IDLE_S - 60) * 1000);
      await me(busy);
    }
    expect((await me(busy)).statusCode).toBe(401);
  });

  it('sign-out needs the CSRF token, then ends the provider session', async () => {
    stack = await makeEmployerStack();
    const jar = new Jar();
    await employerSignIn(stack, jar, who);
    const noCsrf = await employerRequest(stack, jar, 'POST', '/v1/employer/auth/sign-out', {
      csrf: false,
    });
    expect(noCsrf.statusCode).toBe(403);
    expect((await me(jar)).statusCode).toBe(200);
    const out = await employerRequest(stack, jar, 'POST', '/v1/employer/auth/sign-out');
    expect(out.statusCode).toBe(200);
    expect(stack.provider.revoked.length).toBe(1);
    expect((await me(jar)).statusCode).toBe(401);
  });
});
