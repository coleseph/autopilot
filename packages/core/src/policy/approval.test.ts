/**
 * T-955 AC 1 (every refusal), AC 4, AC 5 and review conditions 3, 4 and 8, as a table over the pure
 * functions. The send-path integration tests are in part 2.
 */
import { SEND_DAILY_MAX, type SendScope } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import {
  compareScope,
  coversSend,
  type ApprovalRow,
  type SendRefusal,
  type SendFacts,
} from './approval.js';

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const C1 = '33333333-3333-4333-8333-333333333333';
const C2 = '44444444-4444-4444-8444-444444444444';
const V = 3;

const scope: SendScope = {
  profileIds: [P1],
  dailyLimit: 5,
  minFit: 70,
  excludedCompanyIds: [C1],
  answerGroups: ['contact', 'history'],
};
const approval: ApprovalRow = { approvalId: 'a-1', status: 'active', textVersion: V, scope };
const facts: SendFacts = {
  profileId: P1,
  companyIds: [C2],
  fit: 80,
  profileDailyCap: null,
  profileFitThreshold: null,
  coveredToday: 0,
  fields: [{ group: 'contact', certifies: false, risky: false, confirmed: false }],
  provenancePassed: true,
  scamFlag: false,
  duplicate: false,
  companyBlocked: false,
  employer: 'clear',
  employerOrg: null,
  formBeingRead: false,
};
const field = (f: Partial<SendFacts['fields'][number]>): SendFacts['fields'][number] => ({
  group: 'contact',
  certifies: false,
  risky: false,
  confirmed: false,
  ...f,
});

describe('coversSend (T-955 AC 1)', () => {
  it('covers a send that is inside the scope, and names the approval that covered it', () => {
    expect(coversSend(approval, facts, V)).toEqual({ covered: true, approvalId: 'a-1' });
  });

  const cases: [SendRefusal, ApprovalRow | null, Partial<SendFacts>][] = [
    ['no_approval', null, {}],
    ['withdrawn', { ...approval, status: 'withdrawn' }, {}],
    ['outdated_text', { ...approval, textVersion: V - 1 }, {}],
    ['profile_not_covered', approval, { profileId: P2 }],
    ['company_excluded', approval, { companyIds: [C1] }],
    ['company_excluded', approval, { companyIds: [C2, C1] }],
    ['company_blocked', approval, { companyBlocked: true }],
    ['org_new', approval, { employerOrg: { verifiedDaysAgo: 29 } }],
    ['org_new', approval, { employerOrg: { verifiedDaysAgo: 0 } }],
    ['org_new', approval, { employerOrg: { verifiedDaysAgo: null } }],
    ['below_min_fit', approval, { fit: 69 }],
    ['below_min_fit', approval, { fit: 75, profileFitThreshold: 76 }],
    ['daily_limit_reached', approval, { coveredToday: 5 }],
    // T-821 AC 4: no form read for the listing now stored.
    ['form_being_read', approval, { formBeingRead: true }],
    ['daily_limit_reached', approval, { coveredToday: 2, profileDailyCap: 2 }],
    ['certification_question', approval, { fields: [field({ certifies: true, group: 'never' })] }],
    ['answer_group_not_covered', approval, { fields: [field({ group: 'self_id' })] }],
    ['answer_group_not_covered', approval, { fields: [field({ group: null })] }],
    ['unconfirmed_risky_answer', approval, { fields: [field({ risky: true })] }],
    ['provenance_not_passed', approval, { provenancePassed: false }],
    ['scam_flag', approval, { scamFlag: true }],
    ['duplicate', approval, { duplicate: true }],
  ];
  it.each(cases)('refuses with %s', (reason, row, patch) => {
    expect(coversSend(row, { ...facts, ...patch }, V)).toEqual({ covered: false, reason });
  });

  it('puts absent, withdrawn and outdated first, even when the facts are unreadable', () => {
    expect(coversSend(null, 'not facts', V)).toEqual({ covered: false, reason: 'no_approval' });
    expect(coversSend({ ...approval, status: 'withdrawn' }, 7, V)).toEqual({
      covered: false,
      reason: 'withdrawn',
    });
    expect(coversSend({ ...approval, textVersion: 1 }, undefined, V)).toEqual({
      covered: false,
      reason: 'outdated_text',
    });
  });

  it('is not covered when the facts do not parse, and never throws', () => {
    for (const bad of [
      null,
      undefined,
      'x',
      {},
      { ...facts, fit: 'high' },
      { ...facts, extra: 1 },
    ]) {
      expect(coversSend(approval, bad, V)).toEqual({
        covered: false,
        reason: 'answer_group_not_covered',
      });
    }
    expect(
      coversSend({ ...approval, scope: null } as unknown as ApprovalRow, facts, V).covered,
    ).toBe(false);
  });

  it('honours the approval at a later text version than the current one only if it is not older', () => {
    expect(coversSend({ ...approval, textVersion: V + 1 }, facts, V).covered).toBe(true);
  });

  it('covers nothing when the stored scope is outside the limits, such as a daily limit above the maximum', () => {
    const row = { ...approval, scope: { ...scope, dailyLimit: SEND_DAILY_MAX + 1 } };
    expect(coversSend(row, facts, V).covered).toBe(false);
  });

  it('allows a risky field only from a confirmed answer, in a group the scope allows (AC 1, condition 6)', () => {
    const row = { ...approval, scope: { ...scope, answerGroups: ['eligibility' as const] } };
    const risky = (confirmed: boolean) => ({
      ...facts,
      fields: [field({ group: 'eligibility', risky: true, confirmed })],
    });
    expect(coversSend(row, risky(false), V)).toEqual({
      covered: false,
      reason: 'unconfirmed_risky_answer',
    });
    expect(coversSend(row, risky(true), V).covered).toBe(true);
  });
});

describe('coversSend edges the mutation run checks (T-955 AC 1)', () => {
  it('covers a fit exactly at the floor, from the approval or from the profile', () => {
    expect(coversSend(approval, { ...facts, fit: 70 }, V).covered).toBe(true);
    expect(coversSend(approval, { ...facts, fit: 75, profileFitThreshold: 75 }, V).covered).toBe(
      true,
    );
  });

  it('refuses when any one field is bad, not only when all are', () => {
    const ok = field({});
    const out = (bad: Partial<SendFacts['fields'][number]>) =>
      coversSend(approval, { ...facts, fields: [ok, field(bad), ok] }, V);
    expect(out({ certifies: true })).toEqual({ covered: false, reason: 'certification_question' });
    expect(out({ group: 'never' })).toEqual({ covered: false, reason: 'certification_question' });
    expect(out({ group: 'self_id' })).toEqual({
      covered: false,
      reason: 'answer_group_not_covered',
    });
    expect(out({ risky: true })).toEqual({ covered: false, reason: 'unconfirmed_risky_answer' });
  });

  it('is not covered, and does not throw, when reading the approval itself throws', () => {
    const hostile = {
      approvalId: 'a-1',
      status: 'active',
      textVersion: V,
      get scope(): never {
        throw new Error('unreadable');
      },
    } as unknown as ApprovalRow;
    expect(coversSend(hostile, facts, V)).toEqual({
      covered: false,
      reason: 'answer_group_not_covered',
    });
  });
});

describe('certifications are never covered (T-955 AC 4)', () => {
  it('refuses with every answer group ticked and every limit wide open', () => {
    const wide: ApprovalRow = {
      ...approval,
      scope: {
        ...scope,
        dailyLimit: SEND_DAILY_MAX,
        minFit: 0,
        excludedCompanyIds: [],
        answerGroups: ['contact', 'history', 'eligibility', 'self_id', 'consents'],
      },
    };
    for (const group of ['never', 'consents'] as const) {
      const out = coversSend(wide, { ...facts, fields: [field({ group, certifies: true })] }, V);
      expect(out).toEqual({ covered: false, reason: 'certification_question' });
    }
  });
});

describe('a draft that failed provenance is never sent (T-955 AC 5)', () => {
  it('refuses when the pass is missing or stale, whatever the approval says', () => {
    expect(coversSend(approval, { ...facts, provenancePassed: false }, V)).toEqual({
      covered: false,
      reason: 'provenance_not_passed',
    });
  });
});

describe('compareScope (T-955 conditions 4 and 8)', () => {
  const next = (patch: Partial<SendScope>): SendScope => ({ ...scope, ...patch });

  it('sees no change in an identical scope, however the sets are ordered', () => {
    expect(compareScope(scope, next({ answerGroups: ['history', 'contact'] }))).toEqual({
      widened: [],
      narrowed: [],
    });
  });

  it.each<[string, Partial<SendScope>, 'widened' | 'narrowed', string]>([
    ['adding a profile', { profileIds: [P1, P2] }, 'widened', 'profileIds'],
    ['removing a profile', { profileIds: [] }, 'narrowed', 'profileIds'],
    ['swapping a profile', { profileIds: [P2] }, 'widened', 'profileIds'],
    [
      'adding an answer group',
      { answerGroups: ['contact', 'history', 'self_id'] },
      'widened',
      'answerGroups',
    ],
    ['removing an answer group', { answerGroups: ['contact'] }, 'narrowed', 'answerGroups'],
    [
      'swapping an answer group',
      { answerGroups: ['contact', 'self_id'] },
      'widened',
      'answerGroups',
    ],
    ['raising the limit', { dailyLimit: 6 }, 'widened', 'dailyLimit'],
    ['lowering the limit', { dailyLimit: 4 }, 'narrowed', 'dailyLimit'],
    ['lowering the minimum fit', { minFit: 60 }, 'widened', 'minFit'],
    ['raising the minimum fit', { minFit: 80 }, 'narrowed', 'minFit'],
    ['removing an exclusion', { excludedCompanyIds: [] }, 'widened', 'excludedCompanyIds'],
    ['adding an exclusion', { excludedCompanyIds: [C1, C2] }, 'narrowed', 'excludedCompanyIds'],
    ['swapping an exclusion', { excludedCompanyIds: [C2] }, 'widened', 'excludedCompanyIds'],
  ])('%s', (_name, patch, side, field) => {
    const out = compareScope(scope, next(patch));
    expect(out[side]).toEqual([field]);
    expect(out[side === 'widened' ? 'narrowed' : 'widened']).toEqual([]);
  });

  it('reports a widening even when another field in the same request narrows', () => {
    const out = compareScope(scope, next({ dailyLimit: 1, minFit: 50 }));
    expect(out.widened).toEqual(['minFit']);
    expect(out.narrowed).toEqual(['dailyLimit']);
  });
});

describe('coversSend: the current employer (T-998)', () => {
  const ok = coversSend(approval, facts, V);
  it('refuses with its own reason until the person has answered, whatever else is true', () => {
    expect(ok).toMatchObject({ covered: true });
    expect(coversSend(approval, { ...facts, employer: 'unanswered' }, V)).toEqual({
      covered: false,
      reason: 'employer_unanswered',
    });
    // Before any other scope refusal, so an approval given before this item cannot send either.
    expect(coversSend(approval, { ...facts, employer: 'unanswered', companyIds: [C1] }, V)).toEqual(
      { covered: false, reason: 'employer_unanswered' },
    );
  });
  it('T-998 AC 1: refuses never and uncertain employers with their own reasons', () => {
    expect(coversSend(approval, { ...facts, employer: 'never' }, V)).toEqual({
      covered: false,
      reason: 'employer_never',
    });
    expect(coversSend(approval, { ...facts, employer: 'uncertain' }, V)).toEqual({
      covered: false,
      reason: 'employer_uncertain',
    });
  });
  it('T-998 AC 1: facts that do not name the employer are not covered (fail closed)', () => {
    const without: Partial<SendFacts> = { ...facts };
    delete without.employer;
    expect(coversSend(approval, without, V)).toMatchObject({ covered: false });
  });
});
