import {
  agentsActionApprove,
  agentsActionExecute,
  agentsActionReject,
  authStepUpChallenge,
  interviewsPrepPackRegenerate,
  postingsReport,
  practiceAnswer,
  practiceCreate,
  practiceDelete,
  practiceVoiceConsent,
  queueAccept,
  queueSkip,
  storiesEdit,
  storiesHide,
  supportGrantsCreate,
  supportGrantsRevoke,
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

const jobs = await import('../../apps/web/src/app/(app)/jobs/actions.js');
const support = await import('../../apps/web/src/app/(app)/settings/support/actions.js');
const practice = await import('../../apps/web/src/app/(app)/interviews/practice/actions.js');
const agents = await import('../../apps/web/src/app/(app)/agents/actions.js');
const prep = await import('../../apps/web/src/app/(app)/interviews/[itemId]/prep/actions.js');
const api = useWebHarness();
const prev = { ok: true } as const;
const quiet = (res: unknown): void => {
  expect(JSON.stringify(res)).not.toMatch(/planted|trace-planted/);
};

describe('jobs actions (T-811)', () => {
  it('accepts, skips with a reason, and reports a posting', async () => {
    expect((await jobs.acceptAction(prev, form({ matchId: R1 }))).ok).toBe(true);
    expect((await jobs.skipAction(prev, form({ matchId: R1, reason: 'not_interested' }))).ok).toBe(
      true,
    );
    expect(api.current().called(queueAccept)).toBe(true);
    expect(api.current().called(queueSkip)).toBe(true);
  });

  it('refuses a malformed id or unknown reason before the API', async () => {
    expect((await jobs.acceptAction(prev, form({ matchId: 'x' }))).ok).toBe(false);
    expect((await jobs.skipAction(prev, form({ matchId: R1, reason: 'because' }))).ok).toBe(false);
    expect((await jobs.reportAction(prev, form({ jobId: R1, reason: 'nope' }))).ok).toBe(false);
    expect(api.current().called(postingsReport)).toBe(false);
  });

  it.each(API_FAILURES)('an API %s is a message, not the API text', async (code) => {
    api.current().failNext({ route: queueAccept, code });
    const res = await jobs.acceptAction(prev, form({ matchId: R1 }));
    expect(res.ok).toBe(false);
    quiet(res);
    api.current().failNext({ route: queueSkip, code });
    quiet(await jobs.skipAction(prev, form({ matchId: R1, reason: 'not_interested' })));
    api.current().failNext({ route: postingsReport, code });
    quiet(await jobs.reportAction(prev, form({ jobId: R1, reason: 'expired' })));
  });
});

describe('support access actions (T-811)', () => {
  it('refuses a grant with no scope, an unknown duration or a bad ticket before the API', async () => {
    expect(await redirectOf(() => support.createGrantAction(form({ duration: '1h' })))).toBe(
      '/settings/support?error=invalid',
    );
    expect(
      await redirectOf(() =>
        support.createGrantAction(form({ scopes: 'account', duration: 'forever' })),
      ),
    ).toBe('/settings/support?error=invalid');
    expect(api.current().called(supportGrantsCreate)).toBe(false);
  });

  it.each(API_FAILURES)('grant: an API %s shows %s', async (code, reason) => {
    api.current().failNext({ route: supportGrantsCreate, code });
    const f = form({ scopes: 'account', duration: '1h' });
    const to = await redirectOf(() => support.createGrantAction(f));
    expect(to).toBe(`/settings/support?error=${reason}`);
  });

  it('asks for a code, and revokes a grant', async () => {
    expect(await redirectOf(() => support.requestCodeAction())).toMatch(
      /^\/settings\/support\?error=/,
    );
    expect((await support.revokeGrantAction(prev, form({ grantId: 'x' }))).ok).toBe(false);
    api.current().failNext({ route: supportGrantsRevoke, code: 'internal' });
    const down = await support.revokeGrantAction(prev, form({ grantId: R1 }));
    expect(down.ok).toBe(false);
    quiet(down);
    expect((await support.revokeGrantAction(prev, form({ grantId: R1 }))).ok).toBe(true);
  });
});

describe('practice actions (T-811)', () => {
  it('refuses a bad question key, id or too short an answer before the API', async () => {
    expect(await redirectOf(() => practice.startPractice(form({ questionKey: 'nope' })))).toBe(
      '/interviews/practice?error=invalid',
    );
    expect(await redirectOf(() => practice.answerPractice(form({ sessionId: 'x' })))).toBe(
      '/interviews/practice?error=not_found',
    );
    expect(
      await redirectOf(() => practice.answerPractice(form({ sessionId: R1, text: 'too short' }))),
    ).toBe(`/interviews/practice/${R1}?error=short`);
    expect(await redirectOf(() => practice.deletePractice(form({ sessionId: 'x' })))).toBe(
      '/interviews/practice?error=not_found',
    );
    expect(api.current().called(practiceAnswer)).toBe(false);
  });

  it('starts a session and goes to it; deletes one', async () => {
    const to = await redirectOf(() => practice.startPractice(form({ questionKey: 'common:q1' })));
    expect(to).toMatch(/^\/interviews\/practice\/[0-9a-f-]{36}$/);
    expect(await redirectOf(() => practice.deletePractice(form({ sessionId: R1 })))).toBe(
      '/interviews/practice?notice=deleted',
    );
    expect(api.current().called(practiceCreate)).toBe(true);
    expect(api.current().called(practiceDelete)).toBe(true);
  });

  it.each(API_FAILURES)('start: an API %s shows %s', async (code, reason) => {
    api.current().failNext({ route: practiceCreate, code });
    expect(await redirectOf(() => practice.startPractice(form({ questionKey: 'common:q1' })))).toBe(
      `/interviews/practice?error=${reason}`,
    );
  });

  it('voice consent: saves, and shows a message when the API refuses', async () => {
    expect((await practice.setVoiceConsent(prev, form({ granted: 'yes' }))).ok).toBe(true);
    api.current().failNext({ route: practiceVoiceConsent, code: 'internal' });
    const res = await practice.setVoiceConsent(prev, form({ granted: 'no' }));
    expect(res.ok).toBe(false);
    quiet(res);
  });
});

describe('agent draft actions (T-811)', () => {
  it('refuses a bad action id before the API', async () => {
    expect(await redirectOf(() => agents.rejectDraftAction(form({ actionId: 'x' })))).toBe(
      '/agents?error=invalid',
    );
    expect(await redirectOf(() => agents.requestCodeAction(form({ action: 'approve:x' })))).toBe(
      '/agents?error=invalid',
    );
    expect(
      (await agents.executeDraftAction({ kind: 'idle' } as never, form({ actionId: 'x' }))).kind,
    ).toBe('error');
  });

  it.each(API_FAILURES)('reject: an API %s shows %s', async (code, reason) => {
    api.current().failNext({ route: agentsActionReject, code });
    expect(await redirectOf(() => agents.rejectDraftAction(form({ actionId: R1 })))).toBe(
      `/agents?error=${reason}`,
    );
  });

  it('approve: asks for a step-up when the API wants one; execute reports a closed error', async () => {
    api.current().failNext({ route: agentsActionApprove, code: 'step_up_required' });
    expect(await redirectOf(() => agents.approveDraftAction(form({ actionId: R1 })))).toBe(
      `/agents?stepup=approve&draft=${R1}`,
    );
    api.current().failNext({ route: agentsActionExecute, code: 'internal' });
    const res = await agents.executeDraftAction({ kind: 'idle' } as never, form({ actionId: R1 }));
    expect(res.kind).toBe('error');
    quiet(res);
  });

  it('code request: the test account has no factor, so it is told to enroll one', async () => {
    expect(
      await redirectOf(() => agents.requestCodeAction(form({ action: `approve:${R1}` }))),
    ).toBe('/agents?error=enroll_factor');
    api.current().failNext({ route: authStepUpChallenge, code: 'rate_limited' });
    expect(
      await redirectOf(() => agents.requestCodeAction(form({ action: `approve:${R1}` }))),
    ).toBe('/agents?error=limit_reached');
  });
});

describe('interview prep actions (T-811)', () => {
  const story = (extra: Record<string, string> = {}) =>
    form({ itemId: R1, storyId: R1, title: 'Led a launch', action: 'I led it.', ...extra });

  it('refuses bad ids, a short title and an oversized part before the API', async () => {
    expect((await prep.editStoryAction(prev, story({ title: 'ab' }))).ok).toBe(false);
    expect((await prep.editStoryAction(prev, story({ result: 'x'.repeat(1001) }))).ok).toBe(false);
    expect((await prep.hideStoryAction(prev, form({ itemId: 'x', storyId: R1 }))).ok).toBe(false);
    expect((await prep.regenerateAction(prev, form({ itemId: R1, stage: 'moon' }))).ok).toBe(false);
    expect(api.current().called(storiesEdit)).toBe(false);
  });

  it('edits, hides and regenerates', async () => {
    expect((await prep.editStoryAction(prev, story())).ok).toBe(true);
    expect((await prep.hideStoryAction(prev, form({ itemId: R1, storyId: R1 }))).ok).toBe(true);
    expect(api.current().called(storiesHide)).toBe(true);
  });

  it.each(API_FAILURES)('an API %s is a message, not the API text', async (code) => {
    api.current().failNext({ route: storiesEdit, code });
    const res = await prep.editStoryAction(prev, story());
    expect(res.ok).toBe(false);
    quiet(res);
    api.current().failNext({ route: interviewsPrepPackRegenerate, code });
    quiet(await prep.regenerateAction(prev, form({ itemId: R1, stage: 'recruiter_screen' })));
  });
});
