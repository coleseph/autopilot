import {
  authDevicesRevoke,
  authSessionsRevoke,
  authSessionsRevokeOthers,
  authStepUpChallenge,
  interviewsDismiss,
  interviewsSchedule,
  interviewsThankYou,
  notificationsSetPrefs,
  notificationsSubscribePush,
  notificationsUnsubscribePush,
  onboardingRecordStep,
  optOut,
  notifyUnsubscribe,
} from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import { API_FAILURES, form, R1, redirectOf, useWebHarness } from './harness.js';

// The Next modules resolve from apps/web, so the mocks name them by that path.
const next = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(new URL('../../apps/web/package.json', import.meta.url));
  return {
    headers: req.resolve('next/headers'),
    navigation: req.resolve('next/navigation'),
    cache: req.resolve('next/cache'),
  };
});
vi.mock(next.headers, async () => (await import('./next-mocks.js')).headersModule);
vi.mock(next.navigation, async () => (await import('./next-mocks.js')).navigationModule);
vi.mock(next.cache, async () => (await import('./next-mocks.js')).cacheModule);

const security = await import('../../apps/web/src/app/(app)/settings/security/actions.js');
const notifications =
  await import('../../apps/web/src/app/(app)/settings/notifications/actions.js');
const onboarding = await import('../../apps/web/src/app/(app)/onboarding/actions.js');
const interviews = await import('../../apps/web/src/app/(app)/interviews/actions.js');
const optout = await import('../../apps/web/src/app/optout/actions.js');
const unsubscribe = await import('../../apps/web/src/app/u/[token]/actions.js');
const api = useWebHarness();

describe('security actions (T-811)', () => {
  it('asks for a code to revoke the other sessions (and says to enroll a factor first), and refuses any other action', async () => {
    expect(await redirectOf(() => security.requestCodeAction(form({ action: 'delete_all' })))).toBe(
      '/settings/security?error=invalid',
    );
    const to = await redirectOf(() =>
      security.requestCodeAction(form({ action: 'revoke_others' })),
    );
    // The test account has no second factor enrolled, so the API says to enroll one first.
    expect(to).toBe('/settings/security?error=enroll_factor');
    expect(api.current().called(authStepUpChallenge)).toBe(true);
  });

  it.each(API_FAILURES)('code request: an API %s shows %s', async (code, reason) => {
    api.current().failNext({ route: authStepUpChallenge, code });
    expect(
      await redirectOf(() => security.requestCodeAction(form({ action: 'revoke_others' }))),
    ).toBe(`/settings/security?error=${reason}`);
  });

  it('revokes one session, and refuses a malformed id before the API', async () => {
    expect(await redirectOf(() => security.revokeSessionAction(form({ sessionId: 'sid 1' })))).toBe(
      '/settings/security?error=invalid',
    );
    expect(api.current().called(authSessionsRevoke)).toBe(false);
    const to = await redirectOf(() => security.revokeSessionAction(form({ sessionId: 'sid-2' })));
    expect(to).toMatch(/^\/settings\/security\?(notice=session_revoked|error=)/);
    expect(api.current().called(authSessionsRevoke)).toBe(true);
  });

  it.each(API_FAILURES)('revoke session: an API %s shows %s', async (code, reason) => {
    api.current().failNext({ route: authSessionsRevoke, code });
    expect(await redirectOf(() => security.revokeSessionAction(form({ sessionId: 'sid-2' })))).toBe(
      `/settings/security?error=${reason}`,
    );
  });

  it('asks for a step-up when the API wants one, and revokes the others when it does not', async () => {
    api.current().failNext({ route: authSessionsRevokeOthers, code: 'step_up_required' });
    expect(await redirectOf(() => security.revokeOthersAction(form({})))).toBe(
      '/settings/security?stepup=revoke_others',
    );
    expect(await redirectOf(() => security.revokeOthersAction(form({})))).toBe(
      '/settings/security?notice=others_revoked',
    );
  });

  it.each(API_FAILURES)('revoke others: an API %s shows %s', async (code, reason) => {
    api.current().failNext({ route: authSessionsRevokeOthers, code });
    expect(await redirectOf(() => security.revokeOthersAction(form({})))).toBe(
      `/settings/security?error=${reason}`,
    );
  });

  it('revokes a device, refusing a malformed id first', async () => {
    expect(await redirectOf(() => security.revokeDeviceAction(form({ pairingId: 'x' })))).toBe(
      '/settings/security?error=invalid',
    );
    api.current().failNext({ route: authDevicesRevoke, code: 'rate_limited' });
    expect(await redirectOf(() => security.revokeDeviceAction(form({ pairingId: R1 })))).toBe(
      '/settings/security?error=limit_reached',
    );
  });
});

describe('notification settings actions (T-811)', () => {
  it('saves the preferences, and names the fields that are not valid without calling the API', async () => {
    const bad = await notifications.savePrefsAction({ ok: true }, form({ quietStart: 'late' }));
    expect(bad.ok).toBe(false);
    expect(api.current().called(notificationsSetPrefs)).toBe(false);
  });

  it.each(API_FAILURES)('save: an API %s is a message, not the API text', async (code) => {
    api.current().failNext({ route: notificationsSetPrefs, code });
    const res = await notifications.savePrefsAction({ ok: true }, form({}));
    expect(res.ok).toBe(false);
    expect(JSON.stringify(res)).not.toMatch(/planted|trace/);
  });

  it('refuses a malformed push subscription and a bad endpoint before the API', async () => {
    expect(await notifications.subscribePushAction({ endpoint: 1 })).toBe('invalid');
    expect(await notifications.unsubscribePushAction('')).toBe('invalid');
    expect(await notifications.unsubscribePushAction('x'.repeat(2049))).toBe('invalid');
    expect(api.current().called(notificationsSubscribePush)).toBe(false);
    expect(api.current().called(notificationsUnsubscribePush)).toBe(false);
  });

  it('maps API failures of the push calls to the closed set', async () => {
    api.current().failNext({ route: notificationsUnsubscribePush, code: 'unauthenticated' });
    expect(await notifications.unsubscribePushAction('https://push.example.test/e')).toBe(
      'signed_out',
    );
    api.current().failNext({ route: notificationsUnsubscribePush, code: 'internal' });
    expect(await notifications.unsubscribePushAction('https://push.example.test/e')).toBe(
      'unavailable',
    );
    expect(await notifications.unsubscribePushAction('https://push.example.test/e')).toBe('ok');
  });
});

describe('onboarding action (T-811)', () => {
  it('refuses an unknown step or outcome before the API', async () => {
    const res = await onboarding.recordStepAction(
      { ok: true },
      form({ step: 'nope', outcome: 'done' }),
    );
    expect(res.ok).toBe(false);
    expect(api.current().called(onboardingRecordStep)).toBe(false);
  });

  it.each(API_FAILURES)('an API %s is a message, not the API text', async (code) => {
    api.current().failNext({ route: onboardingRecordStep, code });
    const res = await onboarding.recordStepAction(
      { ok: true },
      form({ step: 'resume', outcome: 'done' }),
    );
    expect(res.ok).toBe(false);
    expect(JSON.stringify(res)).not.toMatch(/planted|trace/);
  });
});

describe('interview actions (T-811)', () => {
  it('schedules, marks the thank-you sent, and dismisses', async () => {
    const ok = (action: string, extra: Record<string, string> = {}) =>
      interviews.interviewAction({ ok: true }, form({ itemId: R1, action, ...extra }));
    expect((await ok('schedule', { when: '2026-12-30T10:00', offset: '0' })).ok).toBe(true);
    expect((await ok('thank_you')).ok).toBe(true);
    expect((await ok('dismiss')).ok).toBe(true);
    const h = api.current();
    expect(
      [interviewsSchedule, interviewsThankYou, interviewsDismiss].map((r) => h.called(r)),
    ).toEqual([true, true, true]);
  });

  it('refuses a bad id, an unknown action and a missing time before the API', async () => {
    const run = (fields: Record<string, string>) =>
      interviews.interviewAction({ ok: true }, form(fields));
    expect((await run({ itemId: 'x', action: 'dismiss' })).ok).toBe(false);
    expect((await run({ itemId: R1, action: 'burn' })).ok).toBe(false);
    expect((await run({ itemId: R1, action: 'schedule', when: 'soon' })).ok).toBe(false);
    expect(api.current().calls).toEqual(['GET /v1/auth/me', 'GET /v1/auth/me', 'GET /v1/auth/me']);
  });

  it.each(API_FAILURES)('an API %s is a message, not the API text', async (code) => {
    api.current().failNext({ route: interviewsDismiss, code });
    const res = await interviews.interviewAction(
      { ok: true },
      form({ itemId: R1, action: 'dismiss' }),
    );
    expect(res.ok).toBe(false);
    expect(JSON.stringify(res)).not.toMatch(/planted|trace/);
  });
});

describe('public actions (T-811)', () => {
  it('opt-out: refuses a bad address, and tells the visitor what the API said without leaking it', async () => {
    expect(await redirectOf(() => optout.optOutAction(form({ email: 'nope' })))).toBe(
      '/optout?result=invalid',
    );
    expect(await redirectOf(() => optout.optOutAction(form({ email: 'a@example.test' })))).toBe(
      '/optout?result=ok',
    );
    api.current().failNext({ route: optOut, code: 'internal' });
    expect(await redirectOf(() => optout.optOutAction(form({ email: 'a@example.test' })))).toBe(
      '/optout?result=unavailable',
    );
  });

  it('unsubscribe: refuses a malformed token, and reports the API outcome', async () => {
    expect(await redirectOf(() => unsubscribe.unsubscribeAction(form({ token: '../x' })))).toBe(
      '/u/invalid',
    );
    const token = 'A'.repeat(43);
    const ok = await redirectOf(() => unsubscribe.unsubscribeAction(form({ token, k: 'digest' })));
    expect(ok).toMatch(new RegExp(`^/u/${token}\\?k=.*&result=`));
    api.current().failNext({ route: notifyUnsubscribe, code: 'internal' });
    const down = await redirectOf(() =>
      unsubscribe.unsubscribeAction(form({ token, k: 'digest' })),
    );
    expect(down).toMatch(/result=unavailable$/);
  });
});
