/**
 * T-953 AC 1 (continued): rows that are not entries are skipped and bad ones never loosen a
 * verdict, and an employer entry can only tighten. Helpers repeat those of submission-terms.test.ts.
 */
import {
  type TermsConfirmation,
  type TermsEntry,
  type TermsResolution,
} from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { TERMS_REGISTER_VERSION, entryContentHash } from './submission-terms.js';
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
  capacity: 'owner',
  confirmedBy: 'staff-1',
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
describe('T-953 AC 1: rows that are not entries are skipped, and bad ones never loosen', () => {
  it('null, string and number rows are ignored when the real entry follows them', () => {
    const r = run({
      entries: [null, undefined, 'lever', 7, LEVER],
      confirmations: [confirm(LEVER)],
    });
    expect(got(r)).toEqual(['auto_allowed', 'terms_allow']);
  });

  it('a row for the system that does not parse is one click, never auto_allowed', () => {
    const bad = { ...LEVER, rereadBy: 'soon' };
    expect(got(run({ entries: [bad], confirmations: [confirm(LEVER)] }))).toEqual([
      'one_click',
      'terms_unread',
    ]);
  });

  it('a row that does not parse keeps the register version the caller sent', () => {
    const r = resolveSubmissionTerms({
      system: 'lever',
      employer: null,
      candidateLogin: false,
      today: TODAY,
      register: { version: 'terms-v7', entries: [{ ...LEVER, rereadBy: 'soon' }] },
      confirmations: [],
    });
    expect([r.mode, r.reason, r.registerVersion]).toEqual([
      'one_click',
      'terms_unread',
      'terms-v7',
    ]);
    const m = resolveSubmissionTerms({
      system: 'lever',
      employer: null,
      candidateLogin: false,
      today: TODAY,
      register: { version: 'terms-v7', entries: [{ system: 'lever', verdict: 'manual' }] },
      confirmations: [],
    });
    expect([m.mode, m.registerVersion]).toEqual(['manual', 'terms-v7']);
  });

  it('a manual row with an employer is not the system’s own row', () => {
    const emp = { ...LEVER, employer: 'acme', verdict: 'manual', reason: 'terms_manual_only' };
    expect(got(run({ entries: [emp, LEVER], confirmations: [confirm(LEVER)] })).at(0)).toBe(
      'auto_allowed',
    );
  });

  it('the manual floor reads only the named system and employer', () => {
    const manual = (over: object) => ({ system: 'lever', verdict: 'manual', ...over });
    const unusable = (over: object, rows: unknown[]) =>
      got(
        resolveSubmissionTerms({
          system: 'lever',
          employer: null,
          today: 'bad',
          register: { entries: rows },
          ...over,
        }),
      );
    const MAN = ['manual', 'terms_manual_only'];
    const ONE = ['one_click', 'terms_unread'];
    expect(unusable({}, [manual({})])).toEqual(MAN);
    expect(unusable({}, [manual({ system: 'ashby' })])).toEqual(ONE);
    expect(unusable({}, [{ system: 'lever', verdict: 'one_click' }])).toEqual(ONE);
    expect(unusable({}, [manual({ employer: 'acme' })])).toEqual(ONE);
    expect(unusable({ employer: 'acme' }, [manual({ employer: 'acme' })])).toEqual(MAN);
    expect(unusable({ employer: 'acme' }, [manual({ employer: 'other' })])).toEqual(ONE);
    expect(
      unusable({ employer: 'acme' }, [{ system: 'lever', employer: 'acme', verdict: 'one_click' }]),
    ).toEqual(ONE);
    expect(unusable({ employer: 7 }, [manual({ employer: 'acme' })])).toEqual(ONE);
    expect(unusable({}, [null, 'x', manual({})])).toEqual(MAN);
    expect(unusable({ register: { entries: 'not a list' } }, [])).toEqual(ONE);
    expect(unusable({ register: null }, [])).toEqual(ONE);
    expect(unusable({ system: 7 }, [{ verdict: 'manual' }])).toEqual(ONE);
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

  it('when both are equally restrictive the system’s own reason is the one shown', () => {
    const sys = entry({ system: 'lever', verdict: 'one_click', reason: 'terms_need_counsel' });
    const emp = EMPLOYER({ verdict: 'one_click', reason: 'terms_bar_automation' });
    expect(got(run({ entries: [sys, emp], employer: 'acme' }))).toEqual([
      'one_click',
      'terms_need_counsel',
    ]);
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
