import {
  applicationsReview,
  applicationsReviewApprove,
  applicationsReviewSkip,
  applicationsResumeFile,
  needsYouResolve,
} from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import { API_FAILURES, form, R1, R2, useWebHarness } from './harness.js';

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

const review = await import('../../apps/web/src/app/(app)/review/[applicationId]/actions.js');
const home = await import('../../apps/web/src/app/(app)/actions.js');
const api = useWebHarness();
const prev = { ok: true } as const;
const quiet = (res: unknown): void => {
  expect(JSON.stringify(res)).not.toMatch(/planted|trace-planted/);
};
const NEEDS_YOU = R1;

describe('review actions (T-811)', () => {
  it('skips an application, and says so when it is not the visitor’s', async () => {
    const ok = await review.skipAction(prev, form({ applicationId: R1, reason: 'not_a_fit' }));
    expect(ok.ok).toBe(true);
    expect(api.current().called(applicationsReviewSkip)).toBe(true);
    const other = await review.skipAction(prev, form({ applicationId: R2, reason: 'not_a_fit' }));
    expect(other.ok).toBe(false);
    quiet(other);
  });

  it('refuses a malformed application id on every action, before the API', async () => {
    const bad = form({ applicationId: 'x' });
    for (const run of [
      () => review.editBulletAction(prev, bad),
      () => review.approveAction(prev, bad),
      () => review.skipAction(prev, bad),
      () => review.approveCoverAction(prev, bad),
      () => review.downloadResumeAction(prev, form({ applicationId: 'x', format: 'pdf' })),
    ])
      expect((await run()).ok).toBe(false);
    expect(api.current().called(applicationsReview)).toBe(false);
  });

  it('approves a draft at the version the visitor saw', async () => {
    const res = await review.approveAction(prev, form({ applicationId: R1, draftVersion: '1' }));
    expect(res.ok).toBe(true);
    expect(api.current().called(applicationsReviewApprove)).toBe(true);
  });

  it.each(API_FAILURES)('approve: an API %s is a message, not the API text', async (code) => {
    api.current().failNext({ route: applicationsReviewApprove, code });
    const res = await review.approveAction(prev, form({ applicationId: R1, draftVersion: '1' }));
    expect(res.ok).toBe(false);
    quiet(res);
  });

  it('refuses an edit to a line that is not in the draft, and a cover approval with no letter', async () => {
    expect(
      (
        await review.editBulletAction(
          prev,
          form({
            applicationId: R1,
            path: 'resume.sections.0.bullets.0',
            text: 'x',
            draftVersion: '1',
          }),
        )
      ).ok,
    ).toBe(false);
    expect((await review.approveCoverAction(prev, form({ applicationId: R1 }))).ok).toBe(false);
  });

  it.each(API_FAILURES)('skip: an API %s is a message, not the API text', async (code) => {
    api.current().failNext({ route: applicationsReviewSkip, code });
    const res = await review.skipAction(prev, form({ applicationId: R1, reason: 'not_a_fit' }));
    expect(res.ok).toBe(false);
    quiet(res);
  });

  it.each(API_FAILURES)(
    'the review page load: an API %s throws the retry error, with no API text',
    async (code) => {
      api.current().failNext({ route: applicationsReview, code });
      const run = review.editBulletAction(
        prev,
        form({ applicationId: R1, path: 'a', text: 'b', draftVersion: '1' }),
      );
      await expect(run).rejects.toThrow('review source is not available');
    },
  );

  it('resume download: refuses an unknown format; maps a closed set of API failures', async () => {
    expect(
      (await review.downloadResumeAction(prev, form({ applicationId: R1, format: 'rtf' }))).ok,
    ).toBe(false);
    for (const code of ['conflict', 'rate_limited', 'not_found', 'internal'] as const) {
      api.current().failNext({ route: applicationsResumeFile, code });
      const res = await review.downloadResumeAction(
        prev,
        form({ applicationId: R1, format: 'pdf' }),
      );
      expect(res.ok).toBe(false);
      quiet(res);
    }
  });
});

describe('needs-you action (T-811)', () => {
  it('resolves an item', async () => {
    const res = await home.resolveNeedsYouAction(prev, form({ itemId: NEEDS_YOU, action: 'done' }));
    expect(res.ok).toBe(true);
    expect(api.current().called(needsYouResolve)).toBe(true);
  });

  it('refuses a malformed id, an unknown action, and an answer with no text, before the API', async () => {
    for (const fields of [
      { itemId: 'x', action: 'done' },
      { itemId: NEEDS_YOU, action: 'delete' },
      { itemId: NEEDS_YOU, action: 'answer', text: '  ' },
    ])
      expect((await home.resolveNeedsYouAction(prev, form(fields))).ok).toBe(false);
    expect(api.current().called(needsYouResolve)).toBe(false);
  });

  it.each(API_FAILURES)('an API %s is a message, not the API text', async (code) => {
    api.current().failNext({ route: needsYouResolve, code });
    const res = await home.resolveNeedsYouAction(prev, form({ itemId: NEEDS_YOU, action: 'done' }));
    expect(res.ok).toBe(false);
    quiet(res);
  });
});
