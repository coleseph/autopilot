/**
 * T-969 part 1 (docs/design/T-969.md D11 and condition 2): the in-app coverage refusals
 * `company_blocked` and `org_new`, and how placement shows them.
 */
import type { SendScope } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { ORG_NEW_DAYS } from '../delivery/rules.js';
import { coversSend, type ApprovalRow, type SendFacts } from './approval.js';
import { placeApplication } from './placement.js';
import { not, with_ } from './test-helpers.js';

const V = 1;
const P = '11111111-1111-4111-8111-111111111111';
const C = '22222222-2222-4222-8222-222222222222';
const scope: SendScope = {
  profileIds: [P],
  dailyLimit: 5,
  minFit: 70,
  excludedCompanyIds: [C],
  answerGroups: ['contact', 'history'],
};
const approval: ApprovalRow = { approvalId: 'a-1', status: 'active', textVersion: V, scope };
const facts: SendFacts = {
  profileId: P,
  companyIds: ['33333333-3333-4333-8333-333333333333'],
  fit: 80,
  profileDailyCap: null,
  profileFitThreshold: null,
  coveredToday: 0,
  fields: [],
  provenancePassed: true,
  scamFlag: false,
  duplicate: false,
  companyBlocked: false,
  employer: 'clear',
  employerOrg: null,
  formBeingRead: false,
};

describe('coversSend: in-app refusals (T-969 D11 and condition 2)', () => {
  it('an organisation verified 30 or more days ago is covered; an outside job is unaffected', () => {
    for (const verifiedDaysAgo of [ORG_NEW_DAYS, ORG_NEW_DAYS + 400])
      expect(coversSend(approval, { ...facts, employerOrg: { verifiedDaysAgo } }, V).covered).toBe(
        true,
      );
    expect(coversSend(approval, facts, V).covered).toBe(true);
    expect(ORG_NEW_DAYS).toBe(30);
  });

  it('an excluded company is named before a blocked one, and a block before a new organisation', () => {
    const all = {
      ...facts,
      companyIds: [C],
      companyBlocked: true,
      employerOrg: { verifiedDaysAgo: 1 },
    };
    expect(coversSend(approval, all, V)).toEqual({ covered: false, reason: 'company_excluded' });
    expect(coversSend(approval, { ...all, companyIds: [] }, V)).toEqual({
      covered: false,
      reason: 'company_blocked',
    });
    expect(coversSend(approval, { ...all, companyIds: [], companyBlocked: false }, V)).toEqual({
      covered: false,
      reason: 'org_new',
    });
  });

  it('an organisation verified under 30 days ago, or with no verification date, is new', () => {
    for (const verifiedDaysAgo of [null, 0, 1, ORG_NEW_DAYS - 1])
      expect(coversSend(approval, { ...facts, employerOrg: { verifiedDaysAgo } }, V)).toEqual({
        covered: false,
        reason: 'org_new',
      });
  });

  it('facts without the new fields are not covered (fail closed)', () => {
    const noBlock: Partial<SendFacts> = { ...facts };
    delete noBlock.companyBlocked;
    const noOrg: Partial<SendFacts> = { ...facts };
    delete noOrg.employerOrg;
    for (const old of [noBlock, noOrg]) expect(coversSend(approval, old, V).covered).toBe(false);
    expect(
      coversSend(approval, { ...facts, employerOrg: { verifiedDaysAgo: -1 } }, V).covered,
    ).toBe(false);
  });

  it('places both as one click the person chooses, never as a send', () => {
    for (const reason of ['company_blocked', 'org_new'] as const) {
      const p = placeApplication(with_({ cover: not(reason) }));
      expect(p.outcome).toBe('click');
      expect(p.reasons.map((r) => [r.code, r.category])).toEqual([[reason, 'user_choice']]);
    }
  });
});
