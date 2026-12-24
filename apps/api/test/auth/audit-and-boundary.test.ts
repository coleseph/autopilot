import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { STEP_UP_ROUTE_IDS } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { deviceLabel, eventLeaksSecret, ipPrefix } from '../../src/auth/audit';
import { checkWorkOsSettings, type WorkOsEnvironmentSettings } from '../../src/auth/workos-config';
import { routes } from '@autopilot/contracts';
import { Jar, makeStack, person, request, signIn, signInWithStepUp } from './flow';

describe('audit events', () => {
  it('a sign-in, step-up and sign-out each record one event with a trace id and no secrets', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signInWithStepUp(stack, jar, person());
    await request(stack, jar, 'POST', '/v1/auth/sign-out');
    const names = stack.auth.audit.events.map((e) => e.name);
    expect(names).toContain('auth.sign_in.success');
    expect(names).toContain('auth.step_up.success');
    expect(names).toContain('auth.sign_out');
    for (const e of stack.auth.audit.events) {
      expect(e.traceId.length).toBeGreaterThan(0);
      expect(eventLeaksSecret(e)).toBe(false);
      expect(JSON.stringify(e)).not.toContain(person().email);
    }
  });

  it('eventLeaksSecret flags emails, JWTs, refresh tokens and codes', () => {
    const e = {
      name: 'auth.sign_in.failure',
      userId: null,
      traceId: 't',
      outcome: 'denied',
    } as const;
    expect(eventLeaksSecret({ ...e, detail: 'a@b.com' })).toBe(true);
    expect(eventLeaksSecret({ ...e, detail: 'eyJhbGciOiJFUzI1NiJ9' })).toBe(true);
    expect(eventLeaksSecret({ ...e, detail: 'ap_rt_abc' })).toBe(true);
    expect(eventLeaksSecret({ ...e, detail: '123456' })).toBe(true);
    expect(eventLeaksSecret({ ...e, detail: 'bad_state' })).toBe(false);
  });

  it('failures audit without the code or state', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await request(stack, jar, 'GET', '/v1/auth/callback?code=nope&state=nope');
    const ev = stack.auth.audit.events.find((x) => x.name === 'auth.sign_in.failure');
    expect(ev?.detail).toBe('bad_state');
    await signIn(stack, new Jar(), person(2), 'passkey');
    expect(stack.auth.audit.events.every((x) => !eventLeaksSecret(x))).toBe(true);
  });

  it('ip and device are coarse', () => {
    expect(ipPrefix('203.0.113.77')).toBe('203.0.113.0/24');
    expect(ipPrefix('2001:db8:abcd:1::5')).toBe('2001:db8:abcd::/48');
    expect(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120.0')).toBe(
      'Chrome on macOS',
    );
  });
});

describe('step-up route list', () => {
  const contracts = Object.values(routes) as unknown as readonly {
    id: string;
    stepUp?: boolean;
    auth: { audiences?: readonly string[] };
  }[];
  it('every listed id is a stepUp route for web, or web and the app, never the extension; no other auth route is stepUp', () => {
    for (const id of STEP_UP_ROUTE_IDS) {
      const c = contracts.find((x) => x.id === id);
      expect(c?.stepUp, id).toBe(true);
      // Rule 8 (T-901): the app proves step-up with a grant; the extension can never reach one.
      expect([['web'], ['web', 'mobile']], id).toContainEqual(c?.auth.audiences);
    }
    const flagged = contracts.filter((c) => c.id.startsWith('auth.') && c.stepUp).map((c) => c.id);
    expect(flagged.sort()).toEqual([...STEP_UP_ROUTE_IDS].sort());
  });
});

describe('provider boundary', () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
    });
  it('only src/auth/workos.ts imports the WorkOS SDK', () => {
    const offenders = walk(join(__dirname, '../../src')).filter(
      (f) =>
        /@workos-inc\/node/.test(readFileSync(f, 'utf8')) && !f.endsWith(join('auth', 'workos.ts')),
    );
    expect(offenders).toEqual([]);
  });
});

describe('checkWorkOsSettings', () => {
  const good: WorkOsEnvironmentSettings = {
    passwordEnabled: false,
    smsMfaEnabled: false,
    mfaRequired: true,
    passkeysEnabled: true,
    magicAuthEnabled: true,
    googleOAuthEnabled: true,
    sessionIdleSeconds: 12 * 3600,
    sessionAbsoluteSeconds: 30 * 24 * 3600,
  };
  it('accepts the policy', () => {
    expect(checkWorkOsSettings(good)).toEqual([]);
  });
  it.each([
    [{ passwordEnabled: true }, /password/],
    [{ smsMfaEnabled: true }, /SMS/],
    [{ mfaRequired: false }, /MFA/],
    [{ sessionIdleSeconds: 12 * 3600 + 1 }, /idle/],
    [{ sessionAbsoluteSeconds: 31 * 24 * 3600 }, /absolute/],
  ])('flags %j', (over, re) => {
    expect(checkWorkOsSettings({ ...good, ...over }).join(' ')).toMatch(re);
  });
});
