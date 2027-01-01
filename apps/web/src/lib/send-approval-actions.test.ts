import { SEND_APPROVAL_TEXT, type SendApprovalView } from '@autopilot/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const redirects: string[] = [];
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    redirects.push(to);
    throw new Error('NEXT_REDIRECT');
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('./session.js', () => ({ requireSession: () => Promise.resolve({ userId: 'u' }) }));
vi.mock('./server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
const load = vi.fn();
const grant = vi.fn();
const narrow = vi.fn();
const withdraw = vi.fn();
vi.mock('./send-approval-api.js', () => ({
  loadSendApproval: () => load() as unknown,
  grantSendApproval: (...a: unknown[]) => grant(...a) as unknown,
  narrowSendApproval: (...a: unknown[]) => narrow(...a) as unknown,
  withdrawSendApproval: () => withdraw() as unknown,
}));
const employer = vi.fn();
vi.mock('./current-employer-api.js', () => ({ loadCurrentEmployer: () => employer() as unknown }));
const record = vi.fn();
vi.mock('./onboarding-api.js', () => ({
  recordOnboardingStep: (...a: unknown[]) => record(...a) as unknown,
}));
const redeem = vi.fn();
vi.mock('./step-up.js', () => ({
  redeemStepUp: (...a: unknown[]) => redeem(...a) as unknown,
}));
const start = vi.fn();
vi.mock('./support-api.js', () => ({ startStepUp: () => start() as unknown }));

const { saveSendApprovalAction, sendCodeAction, stopSendingAction, reviewFirstAction } =
  await import('../app/(app)/settings/sending/actions.js');

const P1 = '018f0000-0000-7000-8000-0000000000a1';
const TEXT = JSON.parse(JSON.stringify(SEND_APPROVAL_TEXT)) as SendApprovalView['text'];
const SCOPE = {
  profileIds: [P1],
  dailyLimit: 5,
  minFit: 40,
  excludedCompanyIds: [],
  answerGroups: ['contact' as const],
};
const viewOf = (approval: SendApprovalView['approval']): SendApprovalView => ({
  version: 1,
  text: TEXT,
  ask: approval === null,
  approval,
});
const ACTIVE = viewOf({
  status: 'active',
  textVersion: 1,
  scope: SCOPE,
  grantedAt: '2026-12-19T00:00:00.000Z',
  changedAt: '2026-12-19T00:00:00.000Z',
  withdrawnAt: null,
});

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const good = (over: Record<string, string> = {}) =>
  form({
    version: '1',
    returnTo: '/settings/sending',
    profileId: P1,
    dailyLimit: '5',
    minFit: '40',
    answerGroup: 'contact',
    ...over,
  });
const run = async (fn: () => Promise<void>) => {
  await fn().catch((e: unknown) => {
    if (!(e instanceof Error) || e.message !== 'NEXT_REDIRECT') throw e;
  });
  return redirects.at(-1);
};

describe('send approval actions (T-955)', () => {
  beforeEach(() => {
    redirects.length = 0;
    for (const m of [load, grant, narrow, withdraw, record, redeem, start, employer]) m.mockReset();
    redeem.mockResolvedValue('');
    employer.mockResolvedValue({ ok: true, value: { answered: true, none: true, employers: [] } });
  });

  it('T-998: turning sending on asks who the person works for first, before any code or grant', async () => {
    load.mockResolvedValue({ ok: true, value: viewOf(null) });
    employer.mockResolvedValue({
      ok: true,
      value: { answered: false, none: false, employers: [] },
    });
    const asked = '/settings/employer?returnTo=/settings/sending&ask=1';
    expect(await run(() => sendCodeAction(good()))).toBe(asked);
    expect(await run(() => saveSendApprovalAction(good()))).toBe(asked);
    // A read that fails counts as not answered.
    employer.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await run(() => saveSendApprovalAction(good()))).toBe(asked);
    expect(start).not.toHaveBeenCalled();
    expect(grant).not.toHaveBeenCalled();
  });

  it('refuses a bad form before calling the API', async () => {
    expect(await run(() => saveSendApprovalAction(good({ dailyLimit: '99' })))).toBe(
      '/settings/sending?error=invalid',
    );
    expect(load).not.toHaveBeenCalled();
    expect(grant).not.toHaveBeenCalled();
  });

  it('asks for a step-up when the API asks, and carries the scope to the code box', async () => {
    load.mockResolvedValue({ ok: true, value: viewOf(null) });
    grant.mockResolvedValue({ ok: false, reason: 'step_up_required' });
    const to = await run(() => saveSendApprovalAction(good()));
    const url = new URL(to ?? '', 'https://app.test');
    expect(url.pathname).toBe('/settings/sending');
    expect(url.searchParams.get('stepup')).toBe('grant');
    expect(url.searchParams.getAll('p')).toEqual([P1]);
    expect(url.searchParams.get('limit')).toBe('5');
    expect(narrow).not.toHaveBeenCalled();
  });

  it('grants with the redeemed step-up and, from onboarding, records the step', async () => {
    load.mockResolvedValue({ ok: true, value: viewOf(null) });
    redeem.mockResolvedValue('cookie=1');
    grant.mockResolvedValue({ ok: true, value: ACTIVE });
    record.mockResolvedValue({ ok: true, value: {} });
    expect(await run(() => saveSendApprovalAction(good({ returnTo: '/onboarding' })))).toBe(
      '/onboarding?sending=granted',
    );
    expect(grant).toHaveBeenCalledWith({}, 1, SCOPE, 'cookie=1');
    expect(record).toHaveBeenCalledWith({}, 'send_approval', 'done');
    await run(() => saveSendApprovalAction(good()));
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('reports stale wording and failures without recording the step', async () => {
    load.mockResolvedValue({ ok: true, value: viewOf(null) });
    grant.mockResolvedValueOnce({ ok: true, value: 'stale' });
    expect(await run(() => saveSendApprovalAction(good({ returnTo: '/onboarding' })))).toBe(
      '/onboarding?error=limit_reached',
    );
    grant.mockResolvedValueOnce({ ok: false, reason: 'enroll_factor' });
    expect(await run(() => saveSendApprovalAction(good()))).toBe(
      '/settings/sending?error=enroll_factor',
    );
    expect(record).not.toHaveBeenCalled();
  });

  it('narrows without a step-up, and does nothing for the same scope', async () => {
    load.mockResolvedValue({ ok: true, value: ACTIVE });
    narrow.mockResolvedValue({ ok: true, value: ACTIVE });
    expect(await run(() => saveSendApprovalAction(good({ dailyLimit: '3' })))).toBe(
      '/settings/sending?sending=narrowed',
    );
    expect(narrow).toHaveBeenCalledWith({}, { ...SCOPE, dailyLimit: 3 });
    expect(grant).not.toHaveBeenCalled();
    expect(redeem).not.toHaveBeenCalled();
    expect(await run(() => saveSendApprovalAction(good()))).toBe(
      '/settings/sending?sending=unchanged',
    );
  });

  it('treats widening an active approval as a grant', async () => {
    load.mockResolvedValue({ ok: true, value: ACTIVE });
    grant.mockResolvedValue({ ok: false, reason: 'step_up_required' });
    const to = await run(() => saveSendApprovalAction(good({ dailyLimit: '9' })));
    expect(to).toContain('stepup=grant');
    expect(narrow).not.toHaveBeenCalled();
  });

  it('sends the code and returns to the same page with the challenge', async () => {
    start.mockResolvedValue({ ok: true, value: { challengeId: 'ch-9' } });
    const to = await run(() => sendCodeAction(good({ returnTo: '/onboarding' })));
    expect(to).toContain('/onboarding?stepup=grant');
    expect(to).toContain('challenge=ch-9');
    start.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await run(() => sendCodeAction(good()))).toBe('/settings/sending?error=unavailable');
  });

  it('stops sending, and treats nothing active as already stopped', async () => {
    withdraw.mockResolvedValueOnce({ ok: true, value: { withdrawnAt: 'x', alreadySending: 0 } });
    expect(await run(() => stopSendingAction())).toBe('/settings/sending?sending=withdrawn');
    withdraw.mockResolvedValueOnce({ ok: false, reason: 'not_found' });
    expect(await run(() => stopSendingAction())).toBe('/settings/sending?sending=withdrawn');
    withdraw.mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
    expect(await run(() => stopSendingAction())).toBe('/settings/sending?error=unavailable');
  });

  it('"Show me each one first" stops an active approval, then records the step', async () => {
    load.mockResolvedValue({ ok: true, value: ACTIVE });
    withdraw.mockResolvedValue({ ok: true, value: { withdrawnAt: 'x', alreadySending: 0 } });
    record.mockResolvedValue({ ok: true, value: {} });
    expect(await run(() => reviewFirstAction())).toBe('/onboarding?sending=review_first');
    expect(withdraw).toHaveBeenCalledTimes(1);
    load.mockResolvedValue({ ok: true, value: viewOf(null) });
    await run(() => reviewFirstAction());
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({}, 'send_approval', 'done');
  });

  it('keeps the step open when stopping or recording fails', async () => {
    load.mockResolvedValue({ ok: true, value: ACTIVE });
    withdraw.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await run(() => reviewFirstAction())).toBe('/onboarding?error=unavailable');
    expect(record).not.toHaveBeenCalled();
    load.mockResolvedValue({ ok: true, value: viewOf(null) });
    record.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await run(() => reviewFirstAction())).toBe('/onboarding?error=unavailable');
  });
});
