/**
 * T-953 AC 1: the truth table for `resolveSubmissionTerms`. A system with no entry, an unread
 * entry or an expired one is one click; manual is checked first and is never loosened; a
 * confirmation binds to one entry's exact content; an employer can only tighten.
 */
import {
  TERMS_REASON_TEXT,
  type TermsConfirmation,
  type TermsEntry,
  type TermsResolution,
} from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { TERMS_REGISTER, TERMS_REGISTER_VERSION, entryContentHash } from './submission-terms.js';
import { resolveSubmissionTerms } from './submission-terms-resolve.js';

const TODAY = '2026-12-26';
const entry = (over: Partial<TermsEntry> & Pick<TermsEntry, 'system'>): TermsEntry => ({
  verdict: 'auto_allowed',
  reason: 'terms_allow',
  termsUrl: 'https://www.lever.co/legal/terms-of-service',
  readOn: '2026-12-25',
  readBy: 'session',
  rereadBy: '2027-06-23',
  conditions: [],
  ...over,
});
const confirm = (e: TermsEntry, over: Partial<TermsConfirmation> = {}): TermsConfirmation => ({
  system: e.system,
  employer: e.employer ?? null,
  entryHash: entryContentHash(e),
  withdrawnAt: null,
  ...over,
});

interface Case {
  system?: string;
  employer?: string | null;
  login?: boolean;
  today?: string;
  entries?: unknown[];
  confirmations?: unknown[];
}
const run = (c: Case): TermsResolution =>
  resolveSubmissionTerms({
    system: c.system ?? 'lever',
    employer: c.employer ?? null,
    candidateLogin: c.login ?? false,
    today: c.today ?? TODAY,
    register: { version: TERMS_REGISTER_VERSION, entries: c.entries ?? [] },
    confirmations: c.confirmations ?? [],
  });
const got = (r: TermsResolution) => [r.mode, r.reason];

const LEVER = entry({ system: 'lever' });
const GH = entry({
  system: 'greenhouse',
  termsUrl: 'https://my.greenhouse.io/users/agreement',
  conditions: ['no_candidate_login'],
});

describe('T-953 AC 1: a missing, unread or expired entry is one click', () => {
  it('T-953 AC 1: a system with no entry is one click, "unread"', () => {
    expect(got(run({ entries: [] }))).toEqual(['one_click', 'terms_unread']);
    expect(got(run({ system: 'jobvite', entries: [LEVER] }))).toEqual([
      'one_click',
      'terms_unread',
    ]);
  });

  it('T-953 AC 1: the seeded register is one click for every system until someone confirms', () => {
    const seeded = TERMS_REGISTER;
    const modes = [
      'greenhouse',
      'lever',
      'ashby',
      'smartrecruiters',
      'workable',
      'workday',
      'icims',
    ].map((system) => run({ system, entries: [...seeded] }));
    expect(modes.every((m) => m.mode === 'one_click')).toBe(true);
    expect(modes.map((m) => m.reason)).toEqual([
      'terms_unconfirmed',
      'terms_unconfirmed',
      'terms_unconfirmed',
      'terms_need_counsel',
      'terms_need_counsel',
      'terms_bar_automation',
      'terms_unread',
    ]);
  });

  it('T-953 AC 1: an entry is valid on its re-read day and expired the day after', () => {
    const confirmations = [confirm(LEVER)];
    expect(got(run({ entries: [LEVER], confirmations, today: '2027-06-23' }))).toEqual([
      'auto_allowed',
      'terms_allow',
    ]);
    expect(got(run({ entries: [LEVER], confirmations, today: '2027-06-24' }))).toEqual([
      'one_click',
      'terms_expired',
    ]);
  });

  it('T-953 AC 1: a confirmed, unexpired entry is the only way to auto_allowed', () => {
    const r = run({ entries: [LEVER], confirmations: [confirm(LEVER)] });
    expect(got(r)).toEqual(['auto_allowed', 'terms_allow']);
    expect(r.entryHash).toBe(entryContentHash(LEVER));
    expect(r.registerVersion).toBe(TERMS_REGISTER_VERSION);
  });

  it('T-953 AC 1: a one_click entry stays one click, with its own reason, even if confirmed', () => {
    const e = entry({
      system: 'workable',
      verdict: 'one_click',
      reason: 'terms_need_counsel',
      termsUrl: 'https://jobs.workable.com/terms',
    });
    expect(got(run({ system: 'workable', entries: [e], confirmations: [confirm(e)] }))).toEqual([
      'one_click',
      'terms_need_counsel',
    ]);
  });
});

describe('T-953 AC 1: confirmations bind to the exact entry', () => {
  it('no confirmation, or one for another system, employer or hash, is "unconfirmed"', () => {
    const others = [
      [],
      [confirm(LEVER, { system: 'ashby' })],
      [confirm(LEVER, { employer: 'acme' })],
      [confirm(LEVER, { entryHash: 'f'.repeat(64) })],
      [confirm(entry({ system: 'lever', rereadBy: '2027-06-22' }))],
    ];
    for (const confirmations of others) {
      expect(got(run({ entries: [LEVER], confirmations }))).toEqual([
        'one_click',
        'terms_unconfirmed',
      ]);
    }
  });

  it('a withdrawn confirmation counts for nothing', () => {
    const confirmations = [confirm(LEVER, { withdrawnAt: '2026-12-26T01:00:00Z' })];
    expect(got(run({ entries: [LEVER], confirmations }))).toEqual([
      'one_click',
      'terms_unconfirmed',
    ]);
  });

  it('editing notes keeps the confirmation; editing anything else voids it', () => {
    const confirmations = [confirm(LEVER)];
    const withNotes = { ...LEVER, notes: 'a reviewer note' };
    expect(got(run({ entries: [withNotes], confirmations })).at(0)).toBe('auto_allowed');
    const edited = { ...LEVER, readBy: 'cole' };
    expect(got(run({ entries: [edited], confirmations })).at(0)).toBe('one_click');
  });

  it('the condition no_candidate_login fails when the run used a sign-in', () => {
    const confirmations = [confirm(GH)];
    expect(got(run({ system: 'greenhouse', entries: [GH], confirmations }))).toEqual([
      'auto_allowed',
      'terms_allow',
    ]);
    expect(got(run({ system: 'greenhouse', entries: [GH], confirmations, login: true }))).toEqual([
      'one_click',
      'terms_condition_failed',
    ]);
  });

  it('rules run in order: expiry beats a missing confirmation, which beats a failed condition', () => {
    expect(
      got(run({ system: 'greenhouse', entries: [GH], today: '2030-01-01', login: true }))[1],
    ).toBe('terms_expired');
    expect(got(run({ system: 'greenhouse', entries: [GH], login: true }))[1]).toBe(
      'terms_unconfirmed',
    );
  });
});

describe('T-953 AC 1: manual is checked first and never loosened', () => {
  const MANUAL = entry({
    system: 'lever',
    verdict: 'manual',
    reason: 'terms_manual_only',
  });

  it('a manual entry is manual', () => {
    expect(got(run({ entries: [MANUAL] }))).toEqual(['manual', 'terms_manual_only']);
  });

  it('an expired manual entry is still manual, not one click', () => {
    expect(got(run({ entries: [MANUAL], today: '2030-01-01' }))).toEqual([
      'manual',
      'terms_manual_only',
    ]);
  });

  it('a manual entry that no longer parses is still manual', () => {
    const broken = { ...MANUAL, termsUrl: 'http://not-https.example', rereadBy: 'soon' };
    expect(got(run({ entries: [broken] }))).toEqual(['manual', 'terms_manual_only']);
  });

  it('input that does not validate is one click, unless it names a manual entry', () => {
    expect(got(resolveSubmissionTerms(null))).toEqual(['one_click', 'terms_unread']);
    expect(got(resolveSubmissionTerms({ system: 'lever' }))).toEqual(['one_click', 'terms_unread']);
    const bad = {
      system: 'lever',
      employer: null,
      candidateLogin: 'yes',
      today: 'now',
      register: { version: 'terms-v1', entries: [MANUAL] },
      confirmations: [],
    };
    expect(got(resolveSubmissionTerms(bad))).toEqual(['manual', 'terms_manual_only']);
    expect(got(resolveSubmissionTerms({ ...bad, system: 'ashby' }))).toEqual([
      'one_click',
      'terms_unread',
    ]);
  });

  it('a throwing input resolves to one click, and a throwing manual one to manual', () => {
    const boom = {
      get entries(): never {
        throw new Error('boom');
      },
    };
    expect(got(resolveSubmissionTerms({ register: boom, system: 'lever' }))).toEqual([
      'one_click',
      'terms_unread',
    ]);
    const hostile = new Proxy(
      {},
      {
        get: () => {
          throw new Error('boom');
        },
      },
    );
    expect(got(resolveSubmissionTerms(hostile))).toEqual(['one_click', 'terms_unread']);
  });
});

describe('T-953 AC 1: an employer entry can only tighten', () => {
  const EMPLOYER = (over: Partial<TermsEntry>): TermsEntry =>
    entry({ system: 'lever', employer: 'acme', ...over });
  const run2 = (employerEntry: TermsEntry, confirmations: TermsConfirmation[] = [confirm(LEVER)]) =>
    run({ entries: [LEVER, employerEntry], employer: 'acme', confirmations });

  it('an employer that is manual makes the send manual, though the system is confirmed', () => {
    const e = EMPLOYER({ verdict: 'manual', reason: 'terms_manual_only' });
    expect(got(run2(e))).toEqual(['manual', 'terms_manual_only']);
  });

  it('an expired employer entry that is manual is still manual', () => {
    const e = EMPLOYER({
      verdict: 'manual',
      reason: 'terms_manual_only',
      rereadBy: '2026-12-26',
      readOn: '2026-06-30',
    });
    expect(
      got(
        run({
          entries: [LEVER, e],
          employer: 'acme',
          confirmations: [confirm(LEVER)],
          today: '2027-01-01',
        }),
      ),
    ).toEqual(['manual', 'terms_manual_only']);
  });

  it('an employer that is one click, or unconfirmed, makes the send one click', () => {
    const oneClick = EMPLOYER({ verdict: 'one_click', reason: 'terms_bar_automation' });
    expect(got(run2(oneClick))).toEqual(['one_click', 'terms_bar_automation']);
    expect(got(run2(EMPLOYER({})))).toEqual(['one_click', 'terms_unconfirmed']);
  });

  it('an employer that is auto_allowed and confirmed can not lift a one-click system', () => {
    const sys = entry({ system: 'lever', verdict: 'one_click', reason: 'terms_need_counsel' });
    const emp = EMPLOYER({});
    const r = run({ entries: [sys, emp], employer: 'acme', confirmations: [confirm(emp)] });
    expect(got(r)).toEqual(['one_click', 'terms_need_counsel']);
  });

  it('an employer entry with no system entry is still one click, or tighter', () => {
    const emp = EMPLOYER({});
    expect(got(run({ entries: [emp], employer: 'acme', confirmations: [confirm(emp)] }))).toEqual([
      'one_click',
      'terms_unread',
    ]);
  });

  it('another employer’s entry does not apply', () => {
    const e = EMPLOYER({ verdict: 'manual', reason: 'terms_manual_only' });
    expect(
      got(run({ entries: [LEVER, e], employer: 'other', confirmations: [confirm(LEVER)] })).at(0),
    ).toBe('auto_allowed');
  });
});

describe('T-953: every reason has a sentence a person can read', () => {
  it('each sentence is plain, short and never a quote', () => {
    for (const text of Object.values(TERMS_REASON_TEXT)) {
      expect(text.length).toBeLessThan(140);
      expect(text).not.toMatch(/["“]/u);
    }
  });
});
