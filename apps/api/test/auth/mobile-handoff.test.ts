/**
 * T-902 with T-901 section 2.3: a web session that a phone hand-off page created ends once the code
 * is issued, so nothing is left signed in inside an Android Custom Tab. A session the user already
 * had in that browser is kept. The step-up ticket travels only in the URL fragment.
 */
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Jar, makeStack, person, request, signIn, type Stack } from './flow';
import {
  audits,
  b64u,
  completeInBrowser,
  pairPhone,
  startCode,
  startTicket,
  type Tokens,
} from './mobile-flow';

const me = (stack: Stack, web: Jar) => request(stack, web, 'GET', '/v1/auth/me');
const liveSessions = (stack: Stack) =>
  [...stack.auth.provider.sessions.keys()].filter((s) => !stack.auth.provider.revoked.includes(s));

describe('T-902 hand-off sessions (T-901 section 2.3)', () => {
  it('pairing from a sign-in the hand-off started ends that session once the code is issued', async () => {
    const stack = await makeStack();
    const web = new Jar();
    await signIn(stack, web, person(), 'passkey', { flow: 'mobile' });
    expect((await me(stack, web)).statusCode).toBe(200);
    const sessionsBefore = liveSessions(stack);
    const res = await startCode(stack, web, b64u(randomBytes(32)));
    expect(res.statusCode).toBe(200);
    expect(res.json<{ code: string }>().code).toEqual(expect.any(String));
    // The provider session is gone and the browser's cookies are cleared.
    expect(liveSessions(stack).filter((s) => sessionsBefore.includes(s))).toEqual([]);
    expect((await me(stack, web)).statusCode).toBe(401);
    expect(audits(stack, 'auth.mobile.flow_session_ended')).toHaveLength(1);
    expect(audits(stack, 'auth.mobile.flow_session_kept')).toHaveLength(0);
  });

  it('a session the user already had is kept, even if the page asks for a hand-off sign-in', async () => {
    const stack = await makeStack();
    const web = new Jar();
    const who = person();
    await signIn(stack, web, who, 'passkey');
    // A hand-off sign-in on top of a live session does not mark it.
    await signIn(stack, web, who, 'passkey', { flow: 'mobile' });
    expect((await startCode(stack, web, b64u(randomBytes(32)))).statusCode).toBe(200);
    expect((await me(stack, web)).statusCode).toBe(200);
    expect(audits(stack, 'auth.mobile.flow_session_kept')).toHaveLength(1);
    expect(audits(stack, 'auth.mobile.flow_session_ended')).toHaveLength(0);
  });

  it('a pairing refused for an old sign-in keeps the hand-off session, so the user can re-auth', async () => {
    const stack = await makeStack();
    const web = new Jar();
    await signIn(stack, web, person(), 'passkey', { flow: 'mobile' });
    stack.auth.advance(301_000);
    expect((await startCode(stack, web, b64u(randomBytes(32)))).statusCode).toBe(403);
    expect((await me(stack, web)).statusCode).toBe(200);
    expect(audits(stack, 'auth.mobile.flow_session_ended')).toHaveLength(0);
  });

  it('a step-up re-auth inside a hand-off session keeps the mark, ends the replaced session, and the final code ends the new one', async () => {
    const stack = await makeStack();
    const who = person();
    const { tokens }: { tokens: Tokens } = await pairPhone(stack, who);
    // The step-up page opens in a browser with no session: a hand-off sign-in, then a step-up.
    const browser = new Jar();
    await signIn(stack, browser, who, 'passkey', { flow: 'mobile' });
    const first = liveSessions(stack);
    const step = await signIn(stack, browser, who, 'passkey', { stepUp: true });
    expect(step.json<{ status: string }>().status).toBe('step_up_complete');
    // The session the re-auth replaced is gone at the provider.
    expect(liveSessions(stack).filter((s) => first.includes(s))).toHaveLength(first.length - 1);
    const ticket = await startTicket(stack, tokens, b64u(randomBytes(32)));
    const done = await completeInBrowser(stack, browser, ticket);
    expect(done.statusCode).toBe(200);
    expect((await me(stack, browser)).statusCode).toBe(401);
    expect(audits(stack, 'auth.mobile.flow_session_ended')).toHaveLength(1);
  });

  it('a provider failure ending the hand-off session still gives the app its code, clears the cookies and is audited', async () => {
    const stack = await makeStack();
    const web = new Jar();
    await signIn(stack, web, person(), 'passkey', { flow: 'mobile' });
    stack.auth.provider.revokeSession = () => Promise.reject(new Error('provider down'));
    const res = await startCode(stack, web, b64u(randomBytes(32)));
    expect(res.statusCode).toBe(200);
    expect(res.json<{ code: string }>().code).toEqual(expect.any(String));
    // No cookie is left in the browser, even though the provider still holds the session.
    expect((await me(stack, web)).statusCode).toBe(401);
    const failed = audits(stack, 'auth.mobile.flow_session_end_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.outcome).toBe('error');
    expect(audits(stack, 'auth.mobile.flow_session_ended')).toHaveLength(0);
  });

  it('a provider failure ending the session a step-up replaced does not fail the re-auth and is audited', async () => {
    const stack = await makeStack();
    const who = person();
    const browser = new Jar();
    await signIn(stack, browser, who, 'passkey', { flow: 'mobile' });
    stack.auth.provider.revokeSession = () => Promise.reject(new Error('provider down'));
    const step = await signIn(stack, browser, who, 'passkey', { stepUp: true });
    expect(step.json<{ status: string }>().status).toBe('step_up_complete');
    expect(audits(stack, 'auth.mobile.flow_session_end_failed')).toHaveLength(1);
  });
});
