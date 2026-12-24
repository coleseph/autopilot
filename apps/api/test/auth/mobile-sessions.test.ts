/**
 * T-906: the session and device routes from a phone. Session routes keep meaning web sessions: a
 * phone has none of its own, so it lists the user's web sessions with none marked current, and
 * "sign out other sessions" signs out every web session. Both revokes need a fresh step-up grant
 * from a phone (watchdog condition). The device list is the same as on web.
 */
import { MOBILE_STEP_UP_HEADER, type DeviceSummary } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { errorCode, Jar, makeStack, person, request, type Stack } from './flow';
import { pairPhone, stepUpPhone, type Tokens } from './mobile-flow';

interface Session {
  readonly id: string;
  readonly current: boolean;
}

const sessionsOf = async (stack: Stack, opts: { jar?: Jar; tokens?: Tokens }) => {
  const res = await request(stack, opts.jar ?? new Jar(), 'GET', '/v1/auth/sessions', {
    ...(opts.tokens ? { bearer: opts.tokens.accessToken } : {}),
  });
  expect(res.statusCode).toBe(200);
  return res.json<{ items: Session[] }>().items;
};

const webSid = async (stack: Stack, web: Jar) =>
  (await sessionsOf(stack, { jar: web })).find((s) => s.current)?.id ?? '';

describe('T-906 session, device and deletion routes from a phone', () => {
  it('a phone lists the same devices as the web, itself included', async () => {
    const stack = await makeStack();
    const { tokens, web } = await pairPhone(stack);
    const fromPhone = await request(stack, new Jar(), 'GET', '/v1/auth/devices', {
      bearer: tokens.accessToken,
    });
    expect(fromPhone.statusCode).toBe(200);
    const fromWeb = await request(stack, web, 'GET', '/v1/auth/devices');
    const phone = fromPhone.json<{ items: DeviceSummary[] }>().items;
    expect(phone).toEqual(fromWeb.json<{ items: DeviceSummary[] }>().items);
    expect(phone.map((d) => d.kind)).toEqual(['phone']);
  });

  it("a phone lists the user's web sessions, none of them current", async () => {
    const stack = await makeStack();
    const { tokens, web } = await pairPhone(stack);
    const sid = await webSid(stack, web);
    const items = await sessionsOf(stack, { tokens });
    expect(items.map((s) => s.id)).toContain(sid);
    expect(items.every((s) => !s.current)).toBe(true);
  });

  it("a phone signs out one of its user's web sessions only with a grant, and another user's is not found", async () => {
    const stack = await makeStack();
    const who = person(0);
    const mine = await pairPhone(stack, who);
    const theirs = await pairPhone(stack, person(1));
    const theirSid = await webSid(stack, theirs.web);
    const revoke = (sid: string, grant?: string) =>
      request(stack, new Jar(), 'DELETE', `/v1/auth/sessions/${sid}`, {
        bearer: mine.tokens.accessToken,
        ...(grant === undefined ? {} : { headers: { [MOBILE_STEP_UP_HEADER]: grant } }),
      });
    expect((await revoke(theirSid)).statusCode).toBe(404);
    const sid = await webSid(stack, mine.web);
    // A stolen phone token alone cannot sign the owner out of the web.
    const bare = await revoke(sid);
    expect(bare.statusCode).toBe(403);
    expect(errorCode(bare)).toBe('step_up_required');
    const grant = await stepUpPhone(stack, who, mine.tokens, mine.web);
    expect((await revoke(theirSid, grant)).statusCode).toBe(404);
    const target = await webSid(stack, mine.web);
    expect((await revoke(target, grant)).statusCode).toBe(200);
    expect((await request(stack, mine.web, 'GET', '/v1/auth/sessions')).statusCode).toBe(401);
    expect((await request(stack, theirs.web, 'GET', '/v1/auth/sessions')).statusCode).toBe(200);
  });

  it('"sign out other sessions" from a phone needs a grant, then signs out every web session', async () => {
    const stack = await makeStack();
    const who = person();
    const { tokens, web } = await pairPhone(stack, who);
    const url = '/v1/auth/sessions/revoke-others';
    const bare = await request(stack, new Jar(), 'POST', url, { bearer: tokens.accessToken });
    expect(bare.statusCode).toBe(403);
    expect(errorCode(bare)).toBe('step_up_required');
    const grant = await stepUpPhone(stack, who, tokens, web);
    const before = await sessionsOf(stack, { tokens });
    expect(before.length).toBeGreaterThan(0);
    const res = await request(stack, new Jar(), 'POST', url, {
      bearer: tokens.accessToken,
      headers: { [MOBILE_STEP_UP_HEADER]: grant },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ revoked: number }>().revoked).toBe(before.length);
    expect(await sessionsOf(stack, { tokens })).toEqual([]);
    expect((await request(stack, web, 'GET', '/v1/auth/sessions')).statusCode).toBe(401);
  });

  it('a phone kept through a deletion request reaches only the grace-period allowlist', async () => {
    const stack = await makeStack();
    const who = person();
    const { tokens, web } = await pairPhone(stack, who);
    const userId = (
      await request(stack, new Jar(), 'GET', '/v1/auth/me', { bearer: tokens.accessToken })
    ).json<{ userId: string }>().userId;
    stack.auth.identities.status.set(userId, 'pending_deletion');
    const asPhone = (method: 'GET' | 'DELETE', url: string, grant?: string) =>
      request(stack, new Jar(), method, url, {
        bearer: tokens.accessToken,
        ...(grant === undefined ? {} : { headers: { [MOBILE_STEP_UP_HEADER]: grant } }),
      });
    expect((await asPhone('GET', '/v1/privacy/deletion')).statusCode).toBe(200);
    // Cancelling needs step-up, so the phone's step-up routes are on the allowlist too.
    const bare = await asPhone('DELETE', '/v1/privacy/deletion');
    expect(errorCode(bare)).toBe('step_up_required');
    const grant = await stepUpPhone(stack, who, tokens, web);
    expect((await asPhone('DELETE', '/v1/privacy/deletion', grant)).statusCode).toBe(200);
    const refused = await asPhone('GET', '/v1/profiles');
    expect(refused.statusCode).toBe(403);
    expect(errorCode(refused)).toBe('pending_deletion');
  });

  it('CSRF stays required for web and is not asked of a phone (T-906 acceptance 2)', async () => {
    const stack = await makeStack();
    const { tokens, web } = await pairPhone(stack);
    const body = { name: 'From the phone' };
    const noCsrf = await request(stack, web, 'POST', '/v1/profiles', { body, csrf: false });
    expect(noCsrf.statusCode).toBe(403);
    expect(errorCode(noCsrf)).toBe('forbidden');
    // The same request from web with its CSRF token goes through, so the refusal was the token.
    expect((await request(stack, web, 'POST', '/v1/profiles', { body })).statusCode).toBeLessThan(
      300,
    );
    const phone = await request(stack, new Jar(), 'POST', '/v1/profiles', {
      body,
      bearer: tokens.accessToken,
    });
    expect(phone.statusCode).toBeLessThan(300);
  });
});
