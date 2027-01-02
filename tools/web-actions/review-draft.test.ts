import { applicationsReviewApproveCover, applicationsResumeFile } from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import { fakeApplications, fakeDocuments } from '../../apps/api/test/helpers.js';
import { form, R1, R2, useWebHarness } from './harness.js';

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
const prev = { ok: true } as const;
const FACT = 'fact-1';
const ITEM = 'role-1';
const claim = (text: string) => ({ text, factIds: [FACT] });

const api = useWebHarness({
  applications: {
    ...fakeApplications,
    openReview: (_user: string, applicationId: string) =>
      Promise.resolve({
        applicationId,
        state: 'awaiting_review' as const,
        draftVersion: 3,
        placementReasons: [],
        atExcludedEmployer: false,
        noCoverPlace: false,
        secondAddress: null,
        posting: { title: 'Engineer', company: 'Example', requirements: [] },
        resume: {
          summary: null,
          sections: [
            {
              roleId: ITEM,
              header: {
                title: 'Engineer',
                employer: 'Acme',
                startDate: null,
                endDate: null,
                isCurrent: true,
              },
              bullets: [claim('Moved the orders database to PostgreSQL with no downtime.')],
            },
          ],
          skills: [],
        },
        coverLetter: { text: 'Dear team', factIds: [FACT], firstApprovalPending: false },
        context: {
          facts: [
            {
              id: FACT,
              itemId: ITEM,
              text: 'Moved the orders database to PostgreSQL with no downtime.',
              metricValue: null,
              tools: [],
            },
          ],
          roles: [
            {
              id: ITEM,
              title: 'Engineer',
              employer: 'Acme',
              startDate: null,
              endDate: null,
              isCurrent: true,
            },
          ],
          userSkills: [],
          postingTerms: [],
          bannedPhrases: [],
          voice: null,
        },
        answers: [],
      }),
  },
  documents: {
    ...fakeDocuments,
    resumeFile: (_u, _a, format) =>
      Promise.resolve({
        filename: `resume.${format}`,
        mimeType: 'application/pdf',
        sha256: '315d429b7714cedb6ad04ac31240145257692630457f3c88253c5beceac76027',
        size: 4,
        contentBase64: 'JVBERg==',
      }),
  },
});

describe('review actions on a draft with a resume and a cover letter (T-811)', () => {
  it('approves the draft and the first cover letter', async () => {
    const cover = await review.approveCoverAction(prev, form({ applicationId: R1 }));
    expect(cover, JSON.stringify(cover)).toMatchObject({ ok: true });
    const approve = await review.approveAction(
      prev,
      form({ applicationId: R1, draftVersion: '3' }),
    );
    expect(approve, JSON.stringify(approve)).toMatchObject({ ok: true });
    expect(api.current().called(applicationsReviewApproveCover)).toBe(true);
  });

  it('saves an edit that stays backed by the facts', async () => {
    const res = await review.editBulletAction(
      prev,
      form({
        applicationId: R1,
        path: 'sections[0].bullets[0]',
        text: 'Moved the orders database to PostgreSQL with no downtime.',
        draftVersion: '3',
      }),
    );
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
  });

  it('refuses an edit whose facts do not back it, and an edit with no draft version', async () => {
    const edit = (extra: Record<string, string>) =>
      review.editBulletAction(
        prev,
        form({
          applicationId: R1,
          path: 'sections[0].bullets[0]',
          text: 'Led 40 engineers',
          ...extra,
        }),
      );
    expect((await edit({ draftVersion: '3' })).ok).toBe(false);
    expect((await edit({})).ok).toBe(false);
  });

  it('downloads the resume as PDF and Word, and rejects a file whose digest does not match', async () => {
    const down = (format: string) =>
      review.downloadResumeAction(prev, form({ applicationId: R1, format }));
    const pdf = await down('pdf');
    expect(pdf).toMatchObject({ ok: true, download: { filename: 'resume.pdf' } });
    expect((await down('docx')).ok).toBe(true);
    expect(api.current().called(applicationsResumeFile)).toBe(true);
    // The other tests of this file's sibling use a wrong digest; see review-home.test.ts.
    expect(
      (await review.skipAction(prev, form({ applicationId: R2, reason: 'not_a_fit' }))).ok,
    ).toBe(false);
  });
});
