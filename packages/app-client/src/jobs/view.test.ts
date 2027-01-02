import { POSTING_REPORT_REASONS, QUEUE_SKIP_REASONS, type QueueItem } from '@autopilot/contracts';
import { LANE_REASON_CODES, PLACEMENT_REASON_CODES } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import {
  GHOST_REASON_TEXT,
  ageText,
  canAdd,
  formLine,
  ghostDetail,
  ghostLevel,
  knockoutLines,
  companyLine,
  laneLine,
  sendSentence,
  parseLane,
  parseReportNote,
  parseReportReason,
  parseSkipReason,
  REPORT_LABEL,
  REPORT_OPTIONS,
  reasonText,
  SKIP_LABEL,
  splitByLane,
} from './view.js';

const item = (over: Partial<QueueItem>): QueueItem => ({
  matchId: 'm',
  jobId: 'j',
  title: 'Engineer',
  company: 'Acme',
  fit: 80,
  strength: { score: 70, factors: { fit: 1, materials: 1, timing: 1, warmPath: 0 } },
  lane: 'one_tap',
  sendHow: 'fill_you_submit',
  laneReasons: [],
  ageDays: 3,
  ghostScore: null,
  ghostReasons: [],
  knockouts: [],
  formState: 'ready',
  location: null,
  workStyle: null,
  pay: null,
  workType: null,
  url: null,
  reason: null,
  gap: null,
  savedAt: null,
  companyConfirmed: true,
  ...over,
});

describe('jobs feed view (T-312)', () => {
  it('has a plain sentence for every lane reason code the policy can emit', () => {
    for (const code of LANE_REASON_CODES) {
      expect(reasonText(code), code).not.toBe('Needs a closer look.');
      expect(reasonText(code), code).not.toMatch(/_/);
    }
    expect(reasonText('brand_new_code')).toBe('Needs a closer look.');
  });

  it('T-956: has a plain sentence for every reason code of lane policy v2', () => {
    for (const code of PLACEMENT_REASON_CODES) {
      expect(reasonText(code), code).not.toBe('Needs a closer look.');
      expect(reasonText(code), code).not.toMatch(/_/);
    }
  });

  it('shows the lane and its reasons on every card (AC 2)', () => {
    expect(laneLine(item({ lane: 'auto' }))).toMatch(/^Auto: every check passed/);
    expect(laneLine(item({ lane: 'manual', laneReasons: ['account_required'] }))).toBe(
      'Manual: The site needs you to create an account or sign in.',
    );
    for (const lane of ['auto', 'one_tap', 'manual'] as const) {
      expect(laneLine(item({ lane, laneReasons: ['fit_unscored'] })).length).toBeGreaterThan(8);
    }
  });

  it('T-821 AC 4: says the form is still being read, and offers adding only once it can be used', () => {
    expect(formLine(item({ formState: 'reading' }))).toBe(
      'We are still reading this job’s application form.',
    );
    expect(canAdd(item({ formState: 'reading' }))).toBe(false);
    expect(formLine(item({ formState: 'gone' }))).toBe('This job may have closed.');
    expect(canAdd(item({ formState: 'gone' }))).toBe(false);
    for (const formState of ['ready', 'on_page'] as const) {
      expect(formLine(item({ formState }))).toBeNull();
      expect(canAdd(item({ formState }))).toBe(true);
    }
  });

  it('T-894 AC 3: names a page nobody confirmed in one line, and says nothing about the rest', () => {
    expect(companyLine(item({ companyConfirmed: false }))).toBe(
      'You added this page. We have not confirmed that it belongs to Acme.',
    );
    expect(companyLine(item({ companyConfirmed: false, company: null }))).toBe(
      'You added this page. We have not confirmed that it belongs to this company.',
    );
    expect(companyLine(item({ companyConfirmed: true }))).toBeNull();
    expect(reasonText('company_unconfirmed')).toContain('not confirmed');
  });

  it('groups items into the three tabs and defaults an unknown tab to One-tap', () => {
    const g = splitByLane([item({ lane: 'auto' }), item({ lane: 'manual' }), item({})]);
    expect([g.auto.length, g.one_tap.length, g.manual.length]).toEqual([1, 1, 1]);
    expect(parseLane('manual')).toBe('manual');
    expect(parseLane('../x')).toBe('one_tap');
  });

  it('badges ghost risk only when the score warrants it, and explains why in words', () => {
    expect(ghostLevel(null)).toBe('none');
    expect(ghostLevel(0.2)).toBe('none');
    expect(ghostLevel(0.5)).toBe('watch');
    expect(ghostLevel(0.8)).toBe('high');
    expect(ghostDetail(['age_90d', 'untrusted_apply_url', 'unknown'])).toBe(
      'posted over 90 days ago, apply link goes outside the company and its job board',
    );
    expect(Object.keys(GHOST_REASON_TEXT)).toContain('reposted');
  });

  it('words ages and skip reasons, and rejects a skip reason outside the closed set', () => {
    expect(ageText(null)).toBe('Posting date unknown');
    expect(ageText(0)).toBe('Posted today');
    expect(ageText(1)).toBe('Posted 1 day ago');
    expect(ageText(9)).toBe('Posted 9 days ago');
    expect(Object.keys(SKIP_LABEL).sort()).toEqual([...QUEUE_SKIP_REASONS].sort());
    expect(parseSkipReason('pay_too_low')).toBe('pay_too_low');
    expect(parseSkipReason('whatever')).toBeUndefined();
  });

  it('lists what the posting requires, with its own detail when there is one', () => {
    expect(knockoutLines(item({}))).toEqual([]);
    expect(
      knockoutLines(
        item({
          knockouts: [
            { kind: 'clearance', detail: 'Active TS/SCI' },
            { kind: 'no_sponsorship', detail: null },
          ],
        }),
      ),
    ).toEqual(['Requires a security clearance: Active TS/SCI', 'Does not sponsor visas']);
  });
});

describe('report this posting (CO-16)', () => {
  it('has a plain label for every closed reason, in order', () => {
    expect(REPORT_OPTIONS.map((o) => o.value)).toEqual([...POSTING_REPORT_REASONS]);
    for (const r of POSTING_REPORT_REASONS) expect(REPORT_LABEL[r].length).toBeGreaterThan(5);
  });

  it('accepts only a listed reason', () => {
    expect(parseReportReason('scam')).toBe('scam');
    expect(parseReportReason('spam')).toBeUndefined();
    expect(parseReportReason(null)).toBeUndefined();
  });

  it('trims the note, drops an empty one and refuses one over 500 characters', () => {
    expect(parseReportNote('  asked for money  ')).toBe('asked for money');
    expect(parseReportNote('   ')).toBeUndefined();
    expect(parseReportNote(null)).toBeUndefined();
    expect(parseReportNote('x'.repeat(500))).toHaveLength(500);
    expect(parseReportNote('x'.repeat(501))).toBeNull();
    // Counted the way the API counts (UTF-16 units), so the two never disagree.
    expect(parseReportNote('😀'.repeat(250))).not.toBeNull();
    expect(parseReportNote('😀'.repeat(251))).toBeNull();
  });
});

describe('T-962 AC 3 how a job gets sent, one sentence per job', () => {
  it.each([
    ['send_for_you', 'I can send this one for you.'],
    ['fill_you_submit', 'I fill it in, you press Submit.'],
    [
      'fill_steps',
      'I fill in each step on the employer’s site, you send it. It may ask you to make an account.',
    ],
    ['cannot_fill', 'I cannot fill in this site. You type it, with your answers ready to copy.'],
  ] as const)('words %s', (sendHow, text) => {
    expect(sendSentence(item({ sendHow }))).toBe(text);
  });

  it('never shows the send sentence unless the server says send_for_you', () => {
    for (const sendHow of ['fill_you_submit', 'fill_steps', 'cannot_fill'] as const) {
      expect(sendSentence(item({ sendHow }))).not.toContain('send this one for you');
    }
  });
});
