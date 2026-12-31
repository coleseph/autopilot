import { describe, expect, it } from 'vitest';
import { HARD_DAILY_CEILING } from '../profiles/limits.js';
import { placeApplication, type Placement } from './placement.js';
import {
  draftStageMove,
  draftStagePlacementInput,
  sendStageMove,
  sendStagePlacementInput,
  sendsLeftToday,
  type SendStageFacts,
} from './placement-input.js';

/** A send everything allows, as the click gate reads it. */
const FACTS: SendStageFacts = {
  ats: { kind: 'greenhouse', adapterReady: true },
  form: { unknownRequiredFields: 0, untrustedRequiredFields: 0, minRequiredConfidence: 0.99 },
  riskyIntents: [],
  knockoutUnknowns: 0,
  autonomy: 'auto',
  routeOpen: true,
  terms: 'auto_allowed',
  interactiveCheckDaysAgo: null,
  cover: { covered: true, approvalId: '5f0c1c5e-3a3b-4d53-9a59-6f2f0e9f3c11' },
  reservedBy: 'placer',
  dailyRemaining: 2,
  jobOpen: true,
  duplicateApplied: false,
  scam: false,
  companyExcluded: false,
  companyConfirmed: true,
  fit: { score: 82, minimum: 70 },
};
const place = (over: Partial<SendStageFacts> = {}) =>
  placeApplication(sendStagePlacementInput({ ...FACTS, ...over }));
const moveOf = (over: Partial<SendStageFacts> = {}) => sendStageMove(place(over));

describe('T-956 part 4: the last check before a send', () => {
  it('sends when everything allows it, at the submit stage and not provisionally', () => {
    const input = sendStagePlacementInput(FACTS);
    expect(input.stage).toBe('submit');
    expect(input.form.known).toBe(true);
    expect(input.cover).toEqual({ covered: true });
    const placed = placeApplication(input);
    expect(placed).toMatchObject({ outcome: 'send', lane: 'auto', provisional: false });
    expect(sendStageMove(placed)).toEqual({ kind: 'send' });
  });

  it('a closed send route is a click for the rollout reason, never a send', () => {
    const placed = place({ routeOpen: false });
    expect(placed.reasons.map((r) => r.code)).toEqual(['system_not_open']);
    expect(sendStageMove(placed)).toEqual({
      kind: 'move',
      event: 'demote_lane',
      reason: 'lane_policy',
    });
  });

  it.each([
    [{ dailyRemaining: 0 }, { event: 'defer_send', reason: 'daily_limit' }],
    [
      { cover: { covered: false, reason: 'daily_limit_reached' } },
      { event: 'defer_send', reason: 'daily_limit' },
    ],
    [{ jobOpen: false }, { event: 'skip', reason: 'job_closed' }],
    [{ duplicateApplied: true }, { event: 'skip', reason: 'duplicate_applied' }],
    [{ scam: true }, { event: 'skip', reason: 'scam_flag' }],
    [{ companyExcluded: true }, { event: 'skip', reason: 'company_excluded' }],
    [{ fit: { score: 40, minimum: 70 } }, { event: 'skip', reason: 'weak_match' }],
    [{ terms: 'one_click' }, { event: 'demote_lane', reason: 'lane_policy' }],
    [{ terms: 'manual' }, { event: 'demote_lane', reason: 'lane_policy' }],
    [{ interactiveCheckDaysAgo: 3 }, { event: 'demote_lane', reason: 'lane_policy' }],
    [
      { cover: { covered: false, reason: 'withdrawn' } },
      { event: 'demote_lane', reason: 'lane_policy' },
    ],
    [
      { cover: { covered: false, reason: 'form_being_read' } },
      { event: 'demote_lane', reason: 'lane_policy' },
    ],
  ] as const)('%j moves the application with %j', (over, move) => {
    expect(moveOf(over)).toEqual({ kind: 'move', ...move });
  });

  it('the first skip reason in rule order names the skip', () => {
    expect(moveOf({ jobOpen: false, scam: true, duplicateApplied: true })).toEqual({
      kind: 'move',
      event: 'skip',
      reason: 'duplicate_applied',
    });
  });

  it('a skip wins over a wait, and a wait over a click', () => {
    expect(moveOf({ dailyRemaining: 0, jobOpen: false })).toMatchObject({ event: 'skip' });
    expect(moveOf({ dailyRemaining: 0, terms: 'one_click' })).toMatchObject({
      event: 'defer_send',
    });
  });

  it('T-956 condition 6: a weak or unscored fit never skips or holds what the person reserved', () => {
    const weak = place({ reservedBy: 'user', fit: { score: 40, minimum: 70 } });
    expect(weak.outcome).toBe('send');
    const unscored = place({ reservedBy: 'user', fit: { score: null, minimum: 70 } });
    expect(unscored.outcome).toBe('send');
    // Outside the approval's own minimum it is a click for the person, still never a skip.
    expect(
      moveOf({ reservedBy: 'user', cover: { covered: false, reason: 'below_min_fit' } }),
    ).toMatchObject({ event: 'demote_lane' });
  });

  it('a fit with no score waits at placement but can not be deferred at the click: it goes to review', () => {
    const placed = place({ fit: { score: null, minimum: 70 } });
    expect(placed.outcome).toBe('wait');
    expect(sendStageMove(placed)).toEqual({
      kind: 'move',
      event: 'demote_lane',
      reason: 'lane_policy',
    });
  });

  it('an open question at the click goes to the person’s review (part 4b asks it once instead)', () => {
    const placed = place({ riskyIntents: [{ intent: 'work_authorization', confirmed: false }] });
    expect(placed.outcome).toBe('ask');
    expect(sendStageMove(placed)).toMatchObject({ event: 'demote_lane' });
  });

  it('a skip names the first reason that is both a skip and one the system may skip with', () => {
    const reason = (code: string, outcome: string) =>
      ({ code, outcome, category: null, message: '' }) as Placement['reasons'][number];
    const skip = (reasons: Placement['reasons']): Placement => ({
      ...place(),
      outcome: 'skip',
      reasons,
    });
    const REVIEW = { kind: 'move', event: 'demote_lane', reason: 'lane_policy' };
    // A Manual reason comes first in rule order: it is not the skip's reason.
    expect(
      sendStageMove(skip([reason('ats_unsupported', 'manual'), reason('scam_flag', 'skip')])),
    ).toEqual({ kind: 'move', event: 'skip', reason: 'scam_flag' });
    // A system skip code that did not skip here, and a skip the system may not use, are passed over.
    expect(
      sendStageMove(skip([reason('job_closed', 'click'), reason('company_excluded', 'skip')])),
    ).toEqual({ kind: 'move', event: 'skip', reason: 'company_excluded' });
    expect(
      sendStageMove(skip([reason('review_chosen', 'skip'), reason('job_closed', 'skip')])),
    ).toEqual({ kind: 'move', event: 'skip', reason: 'job_closed' });
    // No usable skip reason at all: the person looks at it.
    expect(sendStageMove(skip([reason('review_chosen', 'skip')]))).toEqual(REVIEW);
    expect(sendStageMove(skip([reason('job_closed', 'click')]))).toEqual(REVIEW);
    expect(sendStageMove(skip([]))).toEqual(REVIEW);
  });

  it('facts that do not validate fail closed to review', () => {
    const placed = place({ dailyRemaining: -1 });
    expect(placed.reasons.map((r) => r.code)).toEqual(['policy_input_invalid']);
    expect(sendStageMove(placed)).toMatchObject({ event: 'demote_lane' });
  });
});

describe('T-956 part 4: sends left today', () => {
  const none = { user: 0, profile: 0 };

  it.each([
    // reservedBy, profile cap, sent today (user, profile), expected
    ['placer', 3, none, 3],
    ['placer', 3, { user: 5, profile: 2 }, 1],
    ['placer', 3, { user: 5, profile: 3 }, 0],
    ['placer', 3, { user: 9, profile: 9 }, 0],
    ['placer', 40, none, HARD_DAILY_CEILING],
    ['placer', 10, { user: HARD_DAILY_CEILING - 1, profile: 0 }, 1],
    // The open question on #785: what the person reserved is held only by the plan's ceiling, so
    // their own choice never waits until tomorrow because a profile's automatic cap is used up.
    ['user', 3, { user: 5, profile: 3 }, HARD_DAILY_CEILING - 5],
    ['user', 0, none, HARD_DAILY_CEILING],
    ['user', 3, { user: HARD_DAILY_CEILING, profile: 0 }, 0],
    ['user', 3, { user: HARD_DAILY_CEILING + 4, profile: 0 }, 0],
  ] as const)('%s, profile cap %i, sent %j: %i left', (reservedBy, cap, sent, left) => {
    expect(sendsLeftToday({ reservedBy, profileDailyCap: cap, sentToday: sent })).toBe(left);
  });

  it('a plan limit can lower the ceiling and never raise it', () => {
    const sentToday = { user: 2, profile: 0 };
    expect(
      sendsLeftToday({ reservedBy: 'user', profileDailyCap: 9, sentToday, hardDaily: 4 }),
    ).toBe(2);
    expect(
      sendsLeftToday({ reservedBy: 'user', profileDailyCap: 9, sentToday, hardDaily: 900 }),
    ).toBe(HARD_DAILY_CEILING - 2);
  });

  it('a count that is not a whole number leaves nothing', () => {
    expect(
      sendsLeftToday({
        reservedBy: 'placer',
        profileDailyCap: Number.NaN,
        sentToday: none,
      }),
    ).toBe(0);
  });
});

describe('T-956 part 4: placing at the draft step', () => {
  const at = (over: Partial<SendStageFacts> = {}, formKnown = true) =>
    placeApplication(draftStagePlacementInput({ ...FACTS, ...over, formKnown }));
  const open = (n: number) => ({
    form: { unknownRequiredFields: n, untrustedRequiredFields: 0, minRequiredConfidence: null },
  });

  it('routes by the lane the rules give: Auto, one click, or by hand', () => {
    expect(draftStageMove(at(), { openQuestions: 0 })).toEqual({ kind: 'route', lane: 'auto' });
    expect(draftStageMove(at({ terms: 'one_click' }), { openQuestions: 0 })).toEqual({
      kind: 'route',
      lane: 'one_tap',
    });
    expect(draftStageMove(at({ terms: 'manual' }), { openQuestions: 0 })).toEqual({
      kind: 'route',
      lane: 'manual',
    });
    expect(at().provisional).toBe(false);
  });

  it('a form that could not be read is done by hand', () => {
    const placed = at({}, false);
    expect(placed.reasons.map((r) => r.code)).toEqual(['form_unknown']);
    expect(draftStageMove(placed, { openQuestions: 0 })).toEqual({ kind: 'route', lane: 'manual' });
  });

  it('T-956 AC 4: a question only the person can answer is asked once, not turned into a click', () => {
    const placed = at(open(2));
    expect(placed.outcome).toBe('ask');
    expect(placed.reasons.map((r) => r.code)).toEqual(['new_question']);
    expect(draftStageMove(placed, { openQuestions: 2 })).toEqual({
      kind: 'move',
      event: 'raise_needs_you',
      reason: 'answers_needed',
    });
  });

  it('an ask with nothing open to answer goes to review, never to a dead end', () => {
    const placed = at({ riskyIntents: [{ intent: 'work_authorization', confirmed: false }] });
    expect(placed.outcome).toBe('ask');
    expect(draftStageMove(placed, { openQuestions: 0 })).toEqual({
      kind: 'route',
      lane: 'one_tap',
    });
  });

  it('a question does not hold back what is done by hand, skipped or waiting', () => {
    expect(draftStageMove(at({ ...open(1), terms: 'manual' }), { openQuestions: 1 })).toEqual({
      kind: 'route',
      lane: 'manual',
    });
    expect(draftStageMove(at({ ...open(1), jobOpen: false }), { openQuestions: 1 })).toEqual({
      kind: 'move',
      event: 'skip',
      reason: 'job_closed',
    });
    expect(draftStageMove(at({ ...open(1), dailyRemaining: 0 }), { openQuestions: 1 })).toEqual({
      kind: 'move',
      event: 'defer_send',
      reason: 'daily_limit',
    });
  });

  it('a wait that is not the daily limit, and facts that do not validate, go to review or by hand', () => {
    expect(draftStageMove(at({ fit: { score: null, minimum: 70 } }), { openQuestions: 0 })).toEqual(
      { kind: 'route', lane: 'one_tap' },
    );
    expect(draftStageMove(at({ dailyRemaining: -1 }), { openQuestions: 0 })).toEqual({
      kind: 'route',
      lane: 'manual',
    });
  });
});
