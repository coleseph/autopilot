/**
 * T-902: the phone hand-off server actions. Each one re-checks the request against
 * MOBILE_REDIRECT_URIS, gates on the web session, and returns a closed step the page renders.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as MobilePair from '../../lib/mobile-pair.js';

const LINK = 'https://app.autopilot.test/m/callback';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const STATE = 'af0ifjsldkjAf0ifjsldkj';
const TICKET = 'Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4Zm9vYmFyYmE';
const pair = {
  redirect_uri: LINK,
  code_challenge: CHALLENGE,
  state: STATE,
  device_label: 'Pixel 9',
};
const stepUp = { redirect_uri: LINK, t: TICKET, state: STATE };
const GRANT = '__Host-ap_step_up=g1; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=300';

const mocks = vi.hoisted(() => ({
  jar: new Map<string, { value: string; options: Record<string, unknown> }>(),
  session: null as { userId: string; linkPending: boolean } | null,
  startPhonePairing: vi.fn(),
  completePhoneStepUp: vi.fn(),
  startStepUp: vi.fn(),
  verifyStepUp: vi.fn(),
}));

vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      set: (name: string, value: string, options: Record<string, unknown>) => {
        mocks.jar.set(name, { value, options });
      },
    }),
}));
vi.mock('../../lib/session.js', () => ({ getSession: () => Promise.resolve(mocks.session) }));
vi.mock('../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({ deps: true }) }));
vi.mock('../../lib/support-api.js', () => ({
  startStepUp: mocks.startStepUp,
  verifyStepUp: mocks.verifyStepUp,
}));
vi.mock('../../lib/mobile-pair.js', async (actual) => ({
  ...(await actual<typeof MobilePair>()),
  startPhonePairing: mocks.startPhonePairing,
  completePhoneStepUp: mocks.completePhoneStepUp,
}));

const {
  approvePairAction,
  codeStepUpAction,
  codeVerifyStepUpAction,
  completeStepUpAction,
  declineAction,
  openHandoffAction,
  passkeyStepUpAction,
} = await import('./actions.js');
const { PENDING_COOKIE, decodePending, mobileRedirectAllowlist } =
  await import('../../lib/mobile-pair.js');

const SIGNED_IN = { userId: '00000000-0000-4000-8000-000000000001', linkPending: false };
const fragmentOf = (url: string) => new URLSearchParams(new URL(url).hash.slice(1));
const pending = (kind: 'pair' | 'step-up') =>
  decodePending(mocks.jar.get(PENDING_COOKIE)?.value, kind, mobileRedirectAllowlist(LINK));

beforeEach(() => {
  vi.stubEnv('MOBILE_REDIRECT_URIS', LINK);
  mocks.jar.clear();
  mocks.session = SIGNED_IN;
  for (const f of [
    mocks.startPhonePairing,
    mocks.completePhoneStepUp,
    mocks.startStepUp,
    mocks.verifyStepUp,
  ])
    f.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('T-902 openHandoffAction', () => {
  it('T-902 AC 1: a request off the allowlist is invalid, whoever asks', async () => {
    expect(
      await openHandoffAction('pair', { ...pair, redirect_uri: 'https://evil.test/m/callback' }),
    ).toEqual({ status: 'error', reason: 'invalid' });
    vi.stubEnv('MOBILE_REDIRECT_URIS', 'none');
    expect(await openHandoffAction('pair', pair)).toEqual({ status: 'error', reason: 'invalid' });
    expect(mocks.jar.size).toBe(0);
  });

  it('signed out: the request waits in the pending cookie and the page goes to sign-in', async () => {
    mocks.session = null;
    expect(await openHandoffAction('pair', pair)).toEqual({
      status: 'sign_in',
      to: '/auth/login?flow=mobile',
    });
    expect(mocks.jar.get(PENDING_COOKIE)?.options).toMatchObject({
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 600,
    });
    expect(pending('pair')).toMatchObject({ kind: 'pair', redirectUri: LINK, state: STATE });
  });

  it('a pending account link must be settled on web first', async () => {
    mocks.session = { ...SIGNED_IN, linkPending: true };
    expect(await openHandoffAction('step-up', stepUp)).toEqual({
      status: 'error',
      reason: 'link_pending',
    });
  });

  it('signed in: ready, with the suggested device label for a pairing only', async () => {
    expect(await openHandoffAction('pair', pair)).toEqual({
      status: 'ready',
      deviceLabel: 'Pixel 9',
    });
    expect(await openHandoffAction('step-up', stepUp)).toEqual({
      status: 'ready',
      deviceLabel: null,
    });
  });
});

describe('T-902 approvePairAction', () => {
  it('pairs, sets the API cookies, and returns to the app with the code in the fragment', async () => {
    mocks.startPhonePairing.mockResolvedValue({
      ok: true,
      value: { code: 'c0de' },
      setCookies: ['__Host-ap_session=; Path=/; Max-Age=0; HttpOnly; Secure', 'garbage'],
    });
    const step = await approvePairAction(pair, '  My phone  ');
    expect(mocks.startPhonePairing.mock.calls[0]?.[2]).toBe('My phone');
    expect(step.status).toBe('return');
    const url = step.status === 'return' ? step.url : '';
    expect(url.startsWith(`${LINK}#`)).toBe(true);
    expect(Object.fromEntries(fragmentOf(url))).toEqual({ code: 'c0de', state: STATE });
    expect(mocks.jar.get('__Host-ap_session')).toMatchObject({
      value: '',
      options: { path: '/', httpOnly: true, secure: true, maxAge: 0 },
    });
    expect(mocks.jar.has('garbage')).toBe(false);
  });

  it('an empty label falls back to the suggested one, then to Phone', async () => {
    mocks.startPhonePairing.mockResolvedValue({ ok: true, value: { code: 'c' }, setCookies: [] });
    await approvePairAction(pair, '   ');
    await approvePairAction({ ...pair, device_label: '' }, '');
    expect(mocks.startPhonePairing.mock.calls.map((c: unknown[]) => c[2])).toEqual([
      'Pixel 9',
      'Phone',
    ]);
  });

  it('a stale sign-in goes back through sign-in with the request kept', async () => {
    mocks.startPhonePairing.mockResolvedValue({
      ok: false,
      reason: 'step_up_required',
      setCookies: [],
    });
    expect(await approvePairAction(pair, '')).toEqual({
      status: 'sign_in',
      to: '/auth/login?stepUp=true',
    });
    expect(pending('pair')).toMatchObject({ kind: 'pair' });
  });

  it('other refusals are passed through as their reason', async () => {
    mocks.startPhonePairing.mockResolvedValue({
      ok: false,
      reason: 'rate_limited',
      setCookies: [],
    });
    expect(await approvePairAction(pair, '')).toEqual({ status: 'error', reason: 'rate_limited' });
  });

  it('refuses a step-up request, a bad request and a signed-out visitor before calling the API', async () => {
    expect(await approvePairAction(stepUp, '')).toEqual({ status: 'error', reason: 'invalid' });
    expect(await approvePairAction({ ...pair, state: '' }, '')).toEqual({
      status: 'error',
      reason: 'invalid',
    });
    mocks.session = null;
    expect((await approvePairAction(pair, '')).status).toBe('sign_in');
    expect(mocks.startPhonePairing).not.toHaveBeenCalled();
  });
});

describe('T-902 declineAction', () => {
  it('returns access_denied to the app with no session needed', async () => {
    mocks.session = null;
    const step = await declineAction('step-up', stepUp);
    const url = step.status === 'return' ? step.url : '';
    expect(Object.fromEntries(fragmentOf(url))).toEqual({ error: 'access_denied', state: STATE });
    expect(await declineAction('pair', {})).toEqual({ status: 'error', reason: 'invalid' });
  });
});

describe('T-902 step-up actions', () => {
  it('passkey: signed in, it goes to a step-up sign-in with the request kept', async () => {
    expect(await passkeyStepUpAction(stepUp)).toEqual({
      status: 'sign_in',
      to: '/auth/login?stepUp=true',
    });
    expect(pending('step-up')).toMatchObject({ kind: 'step-up', ticket: TICKET });
    mocks.session = null;
    expect(await passkeyStepUpAction(stepUp)).toEqual({
      status: 'sign_in',
      to: '/auth/login?flow=mobile',
    });
    expect(await passkeyStepUpAction(pair)).toEqual({ status: 'error', reason: 'invalid' });
  });

  it('code: starts a challenge, or passes the refusal through', async () => {
    mocks.startStepUp.mockResolvedValueOnce({ ok: true, value: { challengeId: 'ch_1' } });
    expect(await codeStepUpAction(stepUp)).toEqual({ status: 'code', challengeId: 'ch_1' });
    mocks.startStepUp.mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
    expect(await codeStepUpAction(stepUp)).toEqual({ status: 'error', reason: 'unavailable' });
    expect(await codeStepUpAction({})).toEqual({ status: 'error', reason: 'invalid' });
    mocks.session = { ...SIGNED_IN, linkPending: true };
    expect(await codeStepUpAction(stepUp)).toEqual({ status: 'error', reason: 'link_pending' });
  });

  it('complete: trades the ticket with the grant the browser holds', async () => {
    mocks.completePhoneStepUp.mockResolvedValueOnce({
      ok: true,
      value: { code: 's7ep' },
      setCookies: [],
    });
    const step = await completeStepUpAction(stepUp);
    expect(mocks.completePhoneStepUp.mock.calls[0]?.[2]).toBe('');
    const url = step.status === 'return' ? step.url : '';
    expect(Object.fromEntries(fragmentOf(url))).toEqual({ code: 's7ep', state: STATE });
    mocks.completePhoneStepUp.mockResolvedValueOnce({
      ok: false,
      reason: 'step_up_required',
      setCookies: [],
    });
    expect(await completeStepUpAction(stepUp)).toEqual({
      status: 'error',
      reason: 'step_up_required',
    });
    expect(await completeStepUpAction(pair)).toEqual({ status: 'error', reason: 'invalid' });
    mocks.session = null;
    expect((await completeStepUpAction(stepUp)).status).toBe('sign_in');
  });

  it('code verify: checks the code, sets the grant, then trades the ticket with it', async () => {
    mocks.verifyStepUp.mockResolvedValueOnce({
      ok: true,
      value: { setCookies: [GRANT], cookieHeader: '__Host-ap_step_up=g1' },
    });
    mocks.completePhoneStepUp.mockResolvedValueOnce({
      ok: true,
      value: { code: 'c2' },
      setCookies: [],
    });
    const step = await codeVerifyStepUpAction(stepUp, 'ch_1', '123456');
    expect(mocks.verifyStepUp.mock.calls[0]?.slice(1)).toEqual(['ch_1', '123456']);
    expect(mocks.completePhoneStepUp.mock.calls[0]?.[2]).toBe('__Host-ap_step_up=g1');
    expect(mocks.jar.get('__Host-ap_step_up')).toMatchObject({
      value: 'g1',
      options: { path: '/', httpOnly: true, secure: true, sameSite: 'strict', maxAge: 300 },
    });
    expect(step.status).toBe('return');
  });

  it('code verify: a wrong code is refused by the API and nothing is traded', async () => {
    mocks.verifyStepUp.mockResolvedValueOnce({ ok: false, reason: 'invalid_code' });
    expect(await codeVerifyStepUpAction(stepUp, 'ch_1', '000000')).toEqual({
      status: 'error',
      reason: 'invalid_code',
    });
    expect(mocks.completePhoneStepUp).not.toHaveBeenCalled();
  });

  it.each([
    ['a short code', 'ch_1', '12345'],
    ['a code with letters', 'ch_1', '12a456'],
    ['a challenge id with a slash', 'ch/1', '123456'],
    ['an empty challenge id', '', '123456'],
  ])('code verify refuses %s before any call', async (_what, challengeId, code) => {
    expect(await codeVerifyStepUpAction(stepUp, challengeId, code)).toEqual({
      status: 'error',
      reason: 'invalid',
    });
    expect(mocks.verifyStepUp).not.toHaveBeenCalled();
  });

  it('code verify refuses a pairing request and a signed-out visitor', async () => {
    expect(await codeVerifyStepUpAction(pair, 'ch_1', '123456')).toEqual({
      status: 'error',
      reason: 'invalid',
    });
    mocks.session = null;
    expect((await codeVerifyStepUpAction(stepUp, 'ch_1', '123456')).status).toBe('sign_in');
    expect(mocks.verifyStepUp).not.toHaveBeenCalled();
  });
});
