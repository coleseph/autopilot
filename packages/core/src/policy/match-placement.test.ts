import { describe, expect, it } from 'vitest';
import type { ApprovalRow } from './approval.js';
import {
  matchStageCover,
  matchStagePlacementInput,
  type MatchStageFacts,
} from './match-placement.js';
import { placeApplication } from './placement.js';

const P = '00000000-0000-4000-8000-000000000001';
const C = '00000000-0000-4000-8000-000000000002';
const approval = (over: Partial<ApprovalRow> = {}): ApprovalRow => ({
  approvalId: '00000000-0000-4000-8000-000000000003',
  status: 'active',
  textVersion: 2,
  scope: {
    profileIds: [P],
    dailyLimit: 10,
    minFit: 60,
    excludedCompanyIds: [],
    answerGroups: ['contact'],
  },
  ...over,
});
const facts = (over: Partial<MatchStageFacts> = {}): MatchStageFacts => ({
  ats: { kind: 'greenhouse', adapterReady: true },
  autonomy: 'auto',
  routeOpen: true,
  terms: 'auto_allowed',
  interactiveCheckDaysAgo: null,
  cover: { covered: true },
  knockoutUnknowns: 0,
  companyExcluded: false,
  companyConfirmed: true,
  fit: { score: 80, minimum: 60 },
  ...over,
});
const place = (over: Partial<MatchStageFacts> = {}) =>
  placeApplication(matchStagePlacementInput(facts(over)));

describe('lane policy v2 at the match stage (T-956)', () => {
  it('excludes only the companies the approval names', () => {
    const a = approval();
    const others = { ...a, scope: { ...a.scope, excludedCompanyIds: [P] } };
    expect(matchStageCover(others, { profileId: P, companyId: C }, 2)).toEqual({ covered: true });
    expect(matchStageCover(others, { profileId: P, companyId: null }, 2)).toEqual({
      covered: true,
    });
    expect(matchStageCover(others, { profileId: P, companyId: P }, 2)).toMatchObject({
      reason: 'company_excluded',
    });
  });

  it('says the form is not read yet, so the placement is provisional', () => {
    expect(matchStagePlacementInput(facts()).form.known).toBe(false);
    expect(place().provisional).toBe(true);
  });

  it('an unanswered eligibility question is stored as `knockout`, the code the send facts count (part 5)', () => {
    const placed = place({ knockoutUnknowns: 1 });
    expect(placed.reasons.map((r) => r.code)).toContain('knockout');
    // Asked once: not a send, though the lane after the answer is still Auto.
    expect(placed.outcome).toBe('ask');
    expect(place().reasons.map((r) => r.code)).not.toContain('knockout');
  });

  it('the approval covers a match only by its profile-level rules', () => {
    const match = { profileId: P, companyId: C };
    expect(matchStageCover(approval(), match, 2)).toEqual({ covered: true });
    expect(matchStageCover(null, match, 2)).toEqual({ covered: false, reason: 'no_approval' });
    expect(matchStageCover(approval({ status: 'withdrawn' }), match, 2)).toEqual({
      covered: false,
      reason: 'withdrawn',
    });
    expect(matchStageCover(approval({ textVersion: 1 }), match, 2)).toEqual({
      covered: false,
      reason: 'outdated_text',
    });
    expect(matchStageCover(approval(), { profileId: C, companyId: null }, 2)).toEqual({
      covered: false,
      reason: 'profile_not_covered',
    });
    const excluding = approval();
    expect(
      matchStageCover(
        { ...excluding, scope: { ...excluding.scope, excludedCompanyIds: [C] } },
        match,
        2,
      ),
    ).toEqual({ covered: false, reason: 'company_excluded' });
    // A scope that cannot be read is no approval.
    expect(matchStageCover({ ...approval(), scope: null as never }, match, 2)).toEqual({
      covered: false,
      reason: 'no_approval',
    });
  });

  it('a covered match with every check passed is provisionally Auto, with no reason', () => {
    expect(place()).toMatchObject({
      outcome: 'send',
      lane: 'auto',
      reasons: [],
      provisional: true,
      policyVersion: 'lane-v2',
    });
  });

  it('T-956 AC 1: each one-click placement of a match names its reason', () => {
    const codes = (over: Partial<MatchStageFacts>) => {
      const p = place(over);
      return [p.lane, ...p.reasons.map((r) => r.code)];
    };
    // No approval is the person's own choice to review; a profile outside it is "not approved".
    expect(codes({ cover: { covered: false, reason: 'no_approval' } })).toEqual([
      'one_tap',
      'review_chosen',
    ]);
    expect(codes({ cover: { covered: false, reason: 'profile_not_covered' } })).toEqual([
      'one_tap',
      'not_in_approval',
    ]);
    expect(codes({ routeOpen: false })).toEqual(['one_tap', 'system_not_open']);
    expect(codes({ terms: 'one_click' })).toEqual(['one_tap', 'terms_need_person']);
    expect(codes({ autonomy: 'one_tap' })).toEqual(['one_tap', 'review_chosen']);
    expect(codes({ autonomy: 'manual' })).toEqual(['manual', 'profile_manual']);
    expect(codes({ terms: 'manual' })).toEqual(['manual', 'terms_bar_automation']);
    // T-894 D5: a board nobody confirmed is never automatic.
    expect(codes({ companyConfirmed: false })).toEqual(['one_tap', 'company_unconfirmed']);
  });

  it('T-956 AC 2: a weak match is a skip, never a click request, and no match waits for a daily limit', () => {
    const weak = place({ fit: { score: 40, minimum: 60 } });
    expect(weak.outcome).toBe('skip');
    expect(weak.reasons.map((r) => r.code)).toEqual(['weak_match']);
    expect(place().reasons.some((r) => r.code === 'daily_limit')).toBe(false);
  });

  it('T-956 AC 5: an unknown hiring system fails closed to by hand', () => {
    expect(place({ ats: { kind: null, adapterReady: false } }).lane).toBe('manual');
  });
});
