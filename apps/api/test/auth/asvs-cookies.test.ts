/** T-510: evidence tests for the ASVS cookie and session-token requirements (T-103). */
import type { LightMyRequestResponse } from 'fastify';
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../../src/auth/cookies';
import { Jar, makeStack, person, request, signIn } from './flow';

/** Every Set-Cookie line the stack writes across sign-in, step-up and sign-out. */
async function allSetCookies(): Promise<string[]> {
  const stack = await makeStack();
  const jar = new Jar();
  const lines: string[] = [];
  const collect = (res: LightMyRequestResponse) => {
    const raw = res.headers['set-cookie'];
    for (const l of Array.isArray(raw) ? raw : raw ? [raw] : []) lines.push(l);
  };
  const start = await request(stack, jar, 'GET', '/v1/auth/sign-in');
  collect(start);
  const done = await signIn(stack, new Jar(), person(1), 'passkey');
  collect(done);
  const stepUp = await signIn(stack, jar, person(1), 'passkey', { stepUp: true });
  collect(stepUp);
  const out = await request(stack, jar, 'POST', '/v1/auth/sign-out');
  collect(out);
  return lines;
}

const nameOf = (line: string) => line.slice(0, line.indexOf('='));

describe('cookie attributes (ASVS V3.3)', () => {
  it('T-510: test for ASVS V3.3.1 every cookie is Secure and V3.3.3 carries the __Host- prefix', async () => {
    const lines = await allSetCookies();
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) {
      const attrs = line.split('; ').slice(1);
      expect(attrs).toContain('Secure');
      expect(nameOf(line).startsWith('__Host-')).toBe(true);
      expect(attrs).toContain('Path=/');
      expect(attrs.some((a) => /^domain=/i.test(a))).toBe(false);
    }
  });

  it('T-510: test for ASVS V3.3.2 every cookie sets SameSite', async () => {
    for (const line of await allSetCookies()) expect(line.split('; ')).toContain('SameSite=Lax');
  });

  it('T-510: test for ASVS V3.3.4 only the CSRF cookie is readable by scripts', async () => {
    for (const line of await allSetCookies()) {
      const httpOnly = line.split('; ').includes('HttpOnly');
      expect(httpOnly).toBe(nameOf(line) !== COOKIE.csrf);
    }
  });
});

describe('session tokens (ASVS V7.2)', () => {
  it('T-510: test for ASVS V7.2.4 a new session token is issued on every authentication', async () => {
    const stack = await makeStack();
    const first = new Jar();
    await signIn(stack, first, person(1), 'passkey');
    const before = first.get(COOKIE.session);
    const again = first.clone();
    await signIn(stack, again, person(1), 'passkey');
    const after = again.get(COOKIE.session);
    expect(before).toBeTruthy();
    expect(after).toBeTruthy();
    expect(after).not.toBe(before);
  });
});
