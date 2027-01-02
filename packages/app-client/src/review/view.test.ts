// Moved with the view model from apps/web/src/review/view.test.ts (T-905 AC 3). Web keeps its copy,
// which runs over web's browser-test fixture; these run over the fake API's answer.
import { describe, expect, it } from 'vitest';
import { ID, setup } from '../testing/section-setup.js';
import {
  applyEdit,
  buildReviewView,
  formatPeriod,
  loadReview,
  mentions,
  placementReasonLines,
  type ReviewData,
} from './index.js';

async function load(): Promise<ReviewData> {
  const res = await loadReview(setup().call, ID);
  if (!res.ok) throw new Error('load failed');
  return res.value;
}

const needsYou = (d: ReviewData): ReviewData => ({
  ...d,
  answers: [
    ...d.answers,
    {
      fieldLabel: 'Describe a time',
      source: 'needs_you',
      value: null,
      sensitive: false,
      factIds: [],
    },
  ],
});

const withCover = (d: ReviewData, pending: boolean): ReviewData => ({
  ...d,
  coverLetter: {
    text: 'I moved the orders database to PostgreSQL with no downtime at Acme.',
    factIds: ['fact-1', 'fact-gone'],
    firstApprovalPending: pending,
  },
});

describe('buildReviewView (T-905 AC 3)', () => {
  it('marks requirements covered by whole words and shows the source facts under each bullet', async () => {
    const view = buildReviewView(await load());
    expect(view.requirements).toEqual([
      { text: 'PostgreSQL', covered: true },
      { text: 'on-call', covered: true },
      { text: 'Kubernetes', covered: false },
    ]);
    expect(view.sections[0]?.bullets[0]?.sources.map((s) => s.id)).toEqual(['fact-1']);
    expect(view.sections[0]?.bullets[0]?.issues).toEqual([]);
    expect(view.sections[0]?.heading).toBe('Software Engineer at Acme');
    expect(view.sections[0]?.period).toBe('2021-03 to present');
    expect(view.draftVersion).toBe(3);
    expect(view.approved).toBe(false);
  });

  it('T-844: names a project, a course and volunteering for what they are, never "at" a place', async () => {
    const data = await load();
    const heading = (kind?: 'project' | 'education' | 'volunteer') =>
      buildReviewView({
        ...data,
        resume: {
          ...data.resume,
          sections: data.resume.sections.map((s) => ({ ...s, header: { ...s.header, kind } })),
        },
      }).sections[0]?.heading;
    expect(heading()).toBe('Software Engineer at Acme');
    expect(heading('project')).toBe('Project: Software Engineer, Acme');
    expect(heading('education')).toBe('Education: Software Engineer, Acme');
    expect(heading('volunteer')).toBe('Volunteering: Software Engineer, Acme');
  });

  it('never shows the value of a sensitive answer', async () => {
    const data = await load();
    const leaked: ReviewData = {
      ...data,
      answers: data.answers.map((a) => (a.sensitive ? { ...a, value: 'SECRET-VALUE' } : a)),
    };
    expect(JSON.stringify(buildReviewView(leaked))).not.toContain('SECRET-VALUE');
  });

  it('allows approval only when nothing blocks and nothing needs the user', async () => {
    const data = await load();
    expect(buildReviewView(data).canApprove).toBe(true);
    const needs = buildReviewView(needsYou(data));
    expect(needs.canApprove).toBe(false);
    expect(needs.needsYouCount).toBe(1);
    expect(needs.approveBlocker).toContain('Needs you');
    const approved = buildReviewView({ ...data, state: 'approved' });
    expect(approved.approved).toBe(true);
  });

  it('blocks approval when a bullet loses its source', async () => {
    const data = await load();
    const section = data.resume.sections[0];
    if (!section) throw new Error('fixture');
    const broken: ReviewData = {
      ...data,
      resume: {
        ...data.resume,
        sections: [
          {
            ...section,
            header: { ...section.header, employer: null },
            bullets: [{ text: 'Did great things.', factIds: ['nope'] }],
          },
        ],
      },
    };
    const view = buildReviewView(broken);
    expect(view.canApprove).toBe(false);
    expect(view.approveBlocker).toContain('Fix the lines');
    expect(view.sections[0]?.heading).toBe('Software Engineer');
    expect(view.sections[0]?.bullets[0]?.sources).toEqual([]);
    expect(view.sections[0]?.bullets[0]?.issues.length).toBeGreaterThan(0);
  });

  it('T-745: the first cover letter does not block approval (one press), and shows its known sources', async () => {
    const data = await load();
    const pending = buildReviewView(withCover(data, true));
    expect(pending.canApprove).toBe(true);
    expect(pending.approveBlocker).toBeNull();
    expect(pending.coverLetter?.firstApprovalPending).toBe(true);
    expect(pending.coverLetter?.sources.map((s) => s.id)).toEqual(['fact-1']);
    expect(buildReviewView(withCover(data, false)).canApprove).toBe(true);
  });

  it('T-982 AC 5: a form with no place for a letter says so, and approval does not wait for one', async () => {
    const data = await load();
    const none = buildReviewView({ ...data, coverLetter: null, noCoverPlace: true });
    expect(none.noCoverPlace).toBe(true);
    expect(none.coverLetter).toBeNull();
    expect(none.canApprove).toBe(true);
    // A letter that failed to write is not "no place": nothing is claimed about the form.
    expect(buildReviewView({ ...data, coverLetter: null }).noCoverPlace).toBe(false);
    // A written letter wins over the flag.
    expect(buildReviewView({ ...withCover(data, false), noCoverPlace: true }).noCoverPlace).toBe(
      false,
    );
  });
});

describe('why the application is with the person (T-956 D1)', () => {
  it('says each stored reason once in plain words, and never shows a raw code', async () => {
    const data = await load();
    expect(buildReviewView(data).placementReasons).toEqual([]);
    const view = buildReviewView({
      ...data,
      placementReasons: [
        'terms_bar_automation',
        'system_not_open',
        'system_not_open',
        'not_a_code',
      ],
    });
    expect(view.placementReasons).toEqual([
      'This site’s terms do not allow automated applications.',
      'Automatic sending is not open for this site yet.',
    ]);
    expect(placementReasonLines(['terms_need_person'])).toEqual([
      'This site’s terms need you to send it yourself.',
    ]);
  });
});

describe('mentions and formatPeriod (T-905 AC 3)', () => {
  it('matches whole words only', () => {
    expect(mentions('we used go daily', 'Go')).toBe(true);
    expect(mentions('a good plan', 'Go')).toBe(false);
    expect(mentions('gopher then go', 'go')).toBe(true);
    expect(mentions('anything', '')).toBe(false);
  });

  it('formats a finished role and one with no dates', () => {
    const header = { title: 'T', employer: null, isCurrent: false };
    expect(formatPeriod({ ...header, startDate: '2019-01-01', endDate: '2020-06-30' })).toBe(
      '2019-01 to 2020-06',
    );
    expect(formatPeriod({ ...header, startDate: null, endDate: null })).toBe('');
  });
});

describe('applyEdit (T-905 AC 3)', () => {
  const path = 'sections[0].bullets[0]';

  it('accepts an edit that stays backed by its fact and keeps the citation', async () => {
    const r = applyEdit(
      await load(),
      path,
      'Moved the orders database to PostgreSQL without downtime.',
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.resume.sections[0]?.bullets[0]?.factIds).toEqual(['fact-1']);
  });

  it('rejects an invented number and a banned phrase', async () => {
    const data = await load();
    const r = applyEdit(data, path, 'Moved the orders database to PostgreSQL and cut cost by 73%.');
    expect(r).toMatchObject({ ok: false, reason: 'failed_validation' });
    if (!r.ok) expect(r.issues.some((i) => i.severity === 'block')).toBe(true);
    expect(
      applyEdit(data, path, 'Rockstar migration of the orders database to PostgreSQL.').ok,
    ).toBe(false);
  });

  it('edits the summary when there is one', async () => {
    const data = await load();
    const withSummary: ReviewData = {
      ...data,
      resume: {
        ...data.resume,
        summary: { text: 'Backend engineer on PostgreSQL.', factIds: ['fact-1'] },
      },
    };
    const r = applyEdit(
      withSummary,
      'summary',
      'Backend engineer who moved a database to PostgreSQL.',
    );
    if (r.ok) expect(r.data.resume.summary?.text).toContain('moved a database');
    expect(applyEdit(data, 'summary', 'text')).toMatchObject({ ok: false, reason: 'bad_path' });
  });

  it('rejects empty, too-long and unknown-path edits without touching the data', async () => {
    const data = await load();
    expect(applyEdit(data, path, '   ')).toMatchObject({ ok: false, reason: 'empty' });
    expect(applyEdit(data, path, 'x'.repeat(401))).toMatchObject({ ok: false, reason: 'too_long' });
    expect(applyEdit(data, 'sections[9].bullets[0]', 'text')).toMatchObject({
      ok: false,
      reason: 'bad_path',
    });
    expect(applyEdit(data, 'skills[0]', 'text')).toMatchObject({ ok: false, reason: 'bad_path' });
    expect(data.resume.sections[0]?.bullets[0]?.text).toContain('Moved the orders');
  });
});
