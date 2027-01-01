/**
 * Lane policy v2 (T-956): rule order, lanes, reservations and failing closed.
 * docs/design/T-956.md sections 1 to 4. The per-rule table is placement.table.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { LanePolicyInputV2 } from '@autopilot/contracts';
import { LANE_POLICY_V2_VERSION, placeApplication } from './placement.js';
import { codes, not, SENDABLE, with_ } from './test-helpers.js';

describe('placeApplication (T-956)', () => {
  it('sends when nothing holds it back, with no reasons', () => {
    expect(placeApplication(SENDABLE)).toEqual({
      outcome: 'send',
      lane: 'auto',
      reasons: [],
      provisional: false,
      policyVersion: LANE_POLICY_V2_VERSION,
    });
  });

  it('a passive check alone is no reason, and an interactive one ages out after 30 days', () => {
    expect(placeApplication(with_({ interactiveCheckDaysAgo: 30 })).outcome).toBe('send');
    expect(placeApplication(with_({ interactiveCheckDaysAgo: 29 })).outcome).toBe('click');
  });

  it('classes decide in order: Manual, skip, wait, ask, click', () => {
    const all = with_({
      terms: 'one_click',
      knockoutUnknowns: 1,
      dailyRemaining: 0,
      fit: { score: 10, minimum: 70 },
      assessmentRequired: true,
    });
    expect(placeApplication(all).outcome).toBe('manual');
    expect(codes(all)).toEqual([
      'assessment_required',
      'weak_match',
      'daily_limit',
      'knockout',
      'terms_need_person',
    ]);
    expect(placeApplication({ ...all, assessmentRequired: false }).outcome).toBe('skip');
    expect(placeApplication({ ...all, assessmentRequired: false, fit: SENDABLE.fit }).outcome).toBe(
      'wait',
    );
    expect(
      placeApplication({ ...all, assessmentRequired: false, fit: SENDABLE.fit, dailyRemaining: 1 })
        .outcome,
    ).toBe('ask');
  });

  it('the lane is what is left once nothing is skipped, waited for or asked', () => {
    expect(placeApplication(with_({ knockoutUnknowns: 1 })).lane).toBe('auto');
    expect(placeApplication(with_({ knockoutUnknowns: 1, terms: 'one_click' })).lane).toBe(
      'one_tap',
    );
    expect(placeApplication(with_({ dailyRemaining: 0, assessmentRequired: true })).lane).toBe(
      'manual',
    );
  });

  it('a person’s own reservation is never skipped or held for its fit (condition 6)', () => {
    const mine = { reservedBy: 'user' as const };
    expect(placeApplication(with_({ ...mine, fit: { score: 20, minimum: 70 } })).outcome).toBe(
      'send',
    );
    // Their approval's minimum fit still binds: they can send it with one click, never automatically.
    expect(placeApplication(with_({ ...mine, cover: not('below_min_fit') }))).toMatchObject({
      outcome: 'click',
      reasons: [{ code: 'not_in_approval', category: 'user_choice' }],
    });
    expect(placeApplication(with_({ ...mine, fit: { score: null, minimum: 70 } })).outcome).toBe(
      'send',
    );
    // Everything else still skips it.
    for (const over of [
      { duplicateApplied: true },
      { scam: true },
      { companyExcluded: true },
      { jobOpen: false },
    ])
      expect(placeApplication(with_({ ...mine, ...over })).outcome).toBe('skip');
  });

  it('T-894 AC 3: a board nobody confirmed is a click, never sent automatically, even when the person reserved it', () => {
    for (const reservedBy of ['placer', 'user'] as const) {
      const p = placeApplication(with_({ companyConfirmed: false, reservedBy }));
      expect(p.outcome).toBe('click');
      expect(p.lane).toBe('one_tap');
      expect(p.reasons).toMatchObject([{ code: 'company_unconfirmed', category: 'user_choice' }]);
    }
  });

  it('match stage is provisional and an unread form is not Manual there', () => {
    const p = placeApplication(
      with_({ stage: 'match', reservedBy: null, form: { ...SENDABLE.form, known: false } }),
    );
    expect(p.provisional).toBe(true);
    expect(p.outcome).toBe('send');
  });

  it('a site with no known hiring system is named plainly', () => {
    expect(
      placeApplication(with_({ ats: { kind: null, adapterReady: false } })).reasons.at(-1),
    ).toEqual({
      code: 'system_not_open',
      outcome: 'click',
      category: 'rollout',
      message: 'One click: automatic sending is not open on this site yet.',
    });
  });

  it('a job written in the app is sent like one on an open system, and only with its switch open (T-969)', () => {
    const native = { ats: { kind: 'autopilot', adapterReady: true } };
    expect(placeApplication(with_(native)).outcome).toBe('send');
    expect(placeApplication(with_({ ...native, systemOpen: false })).reasons).toMatchObject([
      { code: 'system_not_open' },
    ]);
  });

  it('a profile set to apply by hand gets one press in the app, because no other form exists (T-969)', () => {
    const native = { ats: { kind: 'autopilot', adapterReady: true }, autonomy: 'manual' as const };
    const placed = placeApplication(with_(native));
    expect(placed).toMatchObject({ outcome: 'click', lane: 'one_tap' });
    expect(placed.reasons).toMatchObject([{ code: 'review_chosen', category: 'user_choice' }]);
    // Everything that comes before a click still does.
    expect(placeApplication(with_({ ...native, scam: true })).outcome).toBe('skip');
    expect(placeApplication(with_({ autonomy: 'manual' })).outcome).toBe('manual');
  });

  it('rule edges: the minimum fit and the confidence bar themselves pass', () => {
    expect(placeApplication(with_({ fit: { score: 70, minimum: 70 } })).outcome).toBe('send');
    const form = SENDABLE.form;
    expect(
      placeApplication(with_({ form: { ...form, minRequiredConfidence: 0.95 } })).outcome,
    ).toBe('send');
    expect(
      placeApplication(with_({ form: { ...form, minRequiredConfidence: null } })).outcome,
    ).toBe('send');
    // A known system with no adapter is not the same as no system at all.
    expect(codes(with_({ ats: { kind: null, adapterReady: true } }))).toEqual([
      'ats_unsupported',
      'system_not_open',
    ]);
  });

  it('counts are spelled for one and for many', () => {
    const form = SENDABLE.form;
    const msg = (over: Partial<LanePolicyInputV2>) =>
      placeApplication(with_(over)).reasons.map((r) => r.message);
    expect(msg({ knockoutUnknowns: 1 })).toEqual([
      'We need your answer to 1 eligibility question once.',
    ]);
    expect(msg({ form: { ...form, untrustedRequiredFields: 2 } })).toEqual([
      'Check what 2 questions on this form are asking. We remember it.',
    ]);
    expect(msg({ form: { ...form, unknownRequiredFields: 1 } })).toEqual([
      'Answer 1 new question once. We reuse the answer next time.',
    ]);
  });

  it('sentences name numbers and intents only', () => {
    const p = placeApplication(
      with_({
        fit: { score: 61.6, minimum: 70 },
        riskyIntents: [
          { intent: 'sponsorship', confirmed: false },
          { intent: 'clearance', confirmed: false },
          { intent: 'sponsorship', confirmed: false },
        ],
        interactiveCheckDaysAgo: 1,
      }),
    );
    expect(p.reasons.map((r) => r.message)).toEqual([
      'Skipped: fit 62 is below your minimum of 70.',
      'Confirm your answer to clearance, sponsorship. We never guess these.',
      'One click: this site showed a check that needs a person 1 day ago.',
    ]);
  });

  it('T-956 AC 5: invalid input or an error fails closed to Manual', () => {
    const manual = {
      outcome: 'manual',
      lane: 'manual',
      reasons: [expect.objectContaining({ code: 'policy_input_invalid' })],
    };
    for (const bad of [
      null,
      undefined,
      {},
      'x',
      { ...SENDABLE, extra: 1 },
      { ...SENDABLE, cover: { covered: false } },
      { ...SENDABLE, cover: { covered: false, reason: 'made_up' } },
      { ...SENDABLE, terms: 'maybe' },
      { ...SENDABLE, fit: { score: 101, minimum: 70 } },
    ])
      expect(placeApplication(bad)).toMatchObject(manual);
    const hostile = {
      ...SENDABLE,
      get ats(): never {
        throw new Error('boom');
      },
    };
    expect(placeApplication(hostile)).toMatchObject(manual);
    expect(placeApplication(null)).toEqual({
      outcome: 'manual',
      lane: 'manual',
      reasons: [
        {
          code: 'policy_input_invalid',
          outcome: 'manual',
          category: null,
          message: 'Manual: we could not check this application safely.',
        },
      ],
      provisional: false,
      policyVersion: 'lane-v2',
    });
  });
});
