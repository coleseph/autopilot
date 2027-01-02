import { describe, expect, it } from 'vitest';
import {
  FIXTURE_APPLICATION_ID,
  FIXTURE_EXCLUDED_EMPLOYER_ID,
  FIXTURE_FIRST_COVER_ID,
  FIXTURE_NEEDS_YOU_ID,
  createFixtureReviewSource,
} from './fixture.js';
import { applyEdit, buildReviewView, mentions, type ReviewData } from './view.js';

async function load(id: string): Promise<ReviewData> {
  const data = await createFixtureReviewSource().load(id);
  if (!data) throw new Error('missing fixture');
  return data;
}

describe('buildReviewView', () => {
  it('marks requirements covered by whole words and shows the source facts under each bullet', async () => {
    const view = buildReviewView(await load(FIXTURE_APPLICATION_ID));
    expect(view.requirements).toEqual([
      { text: 'PostgreSQL', covered: true },
      { text: 'on-call', covered: true },
      { text: 'Kubernetes', covered: false },
    ]);
    const bullet = view.sections[0]?.bullets[0];
    expect(bullet?.sources.map((s) => s.id)).toEqual(['fact-1']);
    expect(bullet?.issues).toEqual([]);
    expect(view.sections[0]?.heading).toBe('Software Engineer at Acme');
    expect(view.sections[0]?.period).toBe('2021-03 to present');
  });

  it('never shows the value of a sensitive answer', async () => {
    const view = buildReviewView(await load(FIXTURE_APPLICATION_ID));
    const row = view.answers.find((a) => a.fieldLabel === 'Veteran status');
    expect(row?.display).not.toContain('SECRET');
    expect(JSON.stringify(view)).not.toContain('SECRET-VALUE-NEVER-SHOWN');
  });

  it('allows approval only when nothing blocks and nothing needs the user', async () => {
    expect(buildReviewView(await load(FIXTURE_APPLICATION_ID)).canApprove).toBe(true);
    const needs = buildReviewView(await load(FIXTURE_NEEDS_YOU_ID));
    expect(needs.canApprove).toBe(false);
    expect(needs.needsYouCount).toBe(1);
    expect(needs.approveBlocker).toContain('Needs you');
  });

  it('blocks approval when a bullet loses its source', async () => {
    const data = await load(FIXTURE_APPLICATION_ID);
    const section = data.resume.sections[0];
    if (!section) throw new Error('fixture');
    const broken: ReviewData = {
      ...data,
      resume: {
        ...data.resume,
        sections: [{ ...section, bullets: [{ text: 'Did great things.', factIds: [] }] }],
      },
    };
    const view = buildReviewView(broken);
    expect(view.canApprove).toBe(false);
    expect(view.sections[0]?.bullets[0]?.issues[0]?.text).toContain('no source fact');
  });
});

describe('first cover letter (T-403 AC 1, T-745)', () => {
  it('does not block approval, and one approve press approves the letter too', async () => {
    const source = createFixtureReviewSource();
    const data = await source.load(FIXTURE_FIRST_COVER_ID);
    if (!data) throw new Error('fixture');
    const pending = buildReviewView(data);
    expect(pending.canApprove).toBe(true);
    expect(pending.coverLetter?.firstApprovalPending).toBe(true);
    expect(pending.coverLetter?.sources.map((s) => s.id)).toEqual(['fact-1']);
    await source.approve(FIXTURE_FIRST_COVER_ID, 1, 'key', true);
    const after = await source.load(FIXTURE_FIRST_COVER_ID);
    expect(after?.state).toBe('approved');
    expect(after?.coverLetter?.firstApprovalPending).toBe(false);
  });
});

describe('current employer (T-998 AC 9)', () => {
  it('names the company in the warning, and refuses approval until it is confirmed', async () => {
    const source = createFixtureReviewSource();
    const data = await source.load(FIXTURE_EXCLUDED_EMPLOYER_ID);
    if (!data) throw new Error('fixture');
    const view = buildReviewView(data);
    expect(view.employerWarning).toContain(data.posting.company);
    expect(buildReviewView({ ...data, atExcludedEmployer: false }).employerWarning).toBeNull();
    expect(
      buildReviewView({
        ...data,
        atExcludedEmployer: true,
        posting: { ...data.posting, company: ' ' },
      }).employerWarning,
    ).toContain('this company');
  });

  it('T-1014: names the second address and when it is used, or says nothing', async () => {
    const data = await createFixtureReviewSource().load(FIXTURE_EXCLUDED_EMPLOYER_ID);
    if (!data) throw new Error('fixture');
    expect(buildReviewView(data).secondAddressNote).toBeNull();
    const note = buildReviewView({ ...data, secondAddress: 'jane@example.test' }).secondAddressNote;
    expect(note).toContain('jane@example.test');
    expect(note).toContain('If we send this for you');
  });

  it('the fixture source refuses an unconfirmed approval and takes a confirmed one', async () => {
    const source = createFixtureReviewSource();
    expect(await source.approve(FIXTURE_EXCLUDED_EMPLOYER_ID, 1, 'key')).toEqual({
      ok: false,
      kind: 'employer_confirm_needed',
    });
    expect(await source.approve(FIXTURE_EXCLUDED_EMPLOYER_ID, 1, 'key', false, true)).toEqual({
      ok: true,
    });
  });
});

describe('mentions', () => {
  it('matches whole words only', () => {
    expect(mentions('we used go daily', 'Go')).toBe(true);
    expect(mentions('a good plan', 'Go')).toBe(false);
    expect(mentions('anything', '')).toBe(false);
  });
});

describe('applyEdit', () => {
  const path = 'sections[0].bullets[0]';

  it('accepts an edit that stays backed by its fact and keeps the citation', async () => {
    const data = await load(FIXTURE_APPLICATION_ID);
    const r = applyEdit(data, path, 'Moved the orders database to PostgreSQL without downtime.');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.resume.sections[0]?.bullets[0]?.factIds).toEqual(['fact-1']);
  });

  it('rejects an edit that invents a number', async () => {
    const data = await load(FIXTURE_APPLICATION_ID);
    const r = applyEdit(data, path, 'Moved the orders database to PostgreSQL and cut cost by 73%.');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe('failed_validation');
      expect(r.issues.some((i) => i.severity === 'block')).toBe(true);
    }
  });

  it('rejects a banned phrase', async () => {
    const data = await load(FIXTURE_APPLICATION_ID);
    const r = applyEdit(data, path, 'Rockstar migration of the orders database to PostgreSQL.');
    expect(r.ok).toBe(false);
  });

  it('rejects empty, too-long and unknown-path edits without touching the data', async () => {
    const data = await load(FIXTURE_APPLICATION_ID);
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
