import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PLACEMENT_REASON_CODES } from './placement.js';
import { PRESS_REFUSALS, PRESSABLE_REASONS, pressOffer, type PressFacts } from './send-press.js';

const ok: PressFacts = {
  state: 'awaiting_review',
  ats: 'greenhouse',
  killed: false,
  runnerOpen: true,
  terms: 'auto_allowed',
  formUsable: true,
  openQuestions: 0,
  employerConfirmNeeded: false,
  placementReasons: ['certification_question'],
};
const refusalOf = (over: Partial<PressFacts>) => pressOffer({ ...ok, ...over }).refusal;

describe('whether Send is offered in our app (T-1011)', () => {
  it('offers a press for a statement to certify or the person’s own choice to review', () => {
    expect(pressOffer(ok)).toEqual({ offered: true, refusal: null });
    for (const ats of ['greenhouse', 'lever', 'ashby'])
      expect(pressOffer({ ...ok, ats }).offered).toBe(true);
    expect(pressOffer({ ...ok, placementReasons: [...PRESSABLE_REASONS] }).offered).toBe(true);
  });

  it('T-1011 AC 5: a closed switch, a missing terms entry or the kill switch means no Send button', () => {
    expect(refusalOf({ runnerOpen: false })).toBe('route_closed');
    expect(refusalOf({ terms: null })).toBe('terms');
    expect(refusalOf({ killed: true })).toBe('sending_stopped');
    // Terms that need the person to send it themselves are not met by a press on our servers.
    expect(refusalOf({ terms: 'one_click' })).toBe('terms');
    expect(refusalOf({ terms: 'manual' })).toBe('terms');
  });

  it('refuses everything else that is not a plain yes', () => {
    expect(refusalOf({ state: 'approved' })).toBe('not_in_review');
    expect(refusalOf({ state: 'auto_ready' })).toBe('not_in_review');
    expect(refusalOf({ ats: 'workday' })).toBe('system_not_covered');
    expect(refusalOf({ ats: 'autopilot' })).toBe('system_not_covered');
    expect(refusalOf({ formUsable: false })).toBe('form_not_ready');
    expect(refusalOf({ openQuestions: 1 })).toBe('answers_open');
    // A job at an excluded employer is approved by hand after a warning; a press has none, so no Send (T-998 AC 9).
    expect(refusalOf({ employerConfirmNeeded: true })).toBe('employer_confirm_needed');
    // A check, an account or a closed rollout is met only in the person's own browser.
    for (const r of [
      'interactive_check',
      'account_required',
      'system_not_open',
      'terms_need_person',
    ])
      expect(refusalOf({ placementReasons: ['certification_question', r] }), r).toBe(
        'needs_own_browser',
      );
    expect(refusalOf({ placementReasons: [] })).toBe('needs_own_browser');
    expect(refusalOf({ placementReasons: ['a_code_nobody_wrote'] })).toBe('needs_own_browser');
    expect(pressOffer(null).refusal).toBe('invalid');
    expect(pressOffer({ ...ok, extra: 1 }).refusal).toBe('invalid');
    expect(pressOffer({ ...ok, runnerOpen: 'yes' }).refusal).toBe('invalid');
  });

  it('every pressable reason is a reason the placement rules know', () => {
    for (const r of PRESSABLE_REASONS) expect(PLACEMENT_REASON_CODES).toContain(r);
  });

  it('never offers a press unless every fact is the one a press needs (property)', async () => {
    const facts = fc.record({
      state: fc.constantFrom('awaiting_review', 'approved', 'drafted', 'submitting', 'auto_ready'),
      ats: fc.constantFrom('greenhouse', 'lever', 'ashby', 'workday', 'autopilot', ''),
      killed: fc.boolean(),
      runnerOpen: fc.boolean(),
      terms: fc.constantFrom('auto_allowed', 'one_click', 'manual', null),
      formUsable: fc.boolean(),
      openQuestions: fc.integer({ min: 0, max: 3 }),
      employerConfirmNeeded: fc.boolean(),
      placementReasons: fc.array(
        fc.constantFrom(...PRESSABLE_REASONS, 'interactive_check', 'system_not_open', 'x'),
        { maxLength: 4 },
      ),
    });
    await fc.assert(
      fc.property(facts, (f) => {
        const offer = pressOffer(f);
        const all = [
          f.state === 'awaiting_review',
          ['greenhouse', 'lever', 'ashby'].includes(f.ats),
          !f.killed,
          f.runnerOpen,
          f.terms === 'auto_allowed',
          f.formUsable,
          f.openQuestions === 0,
          !f.employerConfirmNeeded,
          f.placementReasons.length > 0,
          f.placementReasons.every((r) => (PRESSABLE_REASONS as readonly string[]).includes(r)),
        ].every(Boolean);
        expect(offer.offered).toBe(all);
        if (!offer.offered) expect(PRESS_REFUSALS).toContain(offer.refusal);
      }),
    );
  });
});
