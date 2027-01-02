/** T-962 AC 3: the sentence on a job follows the lane decision for every lane, approval setting and route. */
import { describe, expect, it } from 'vitest';
import type { LanePolicyInputV2 } from '@autopilot/contracts';
import { placeApplication, PLACEMENT_REASON_CODES, type PlacementReasonCode } from './placement.js';
import { FILL_READY_SYSTEMS } from './hiring-systems.js';
import { sendHowOf } from './send-how.js';
import { not, SENDABLE, with_ } from './test-helpers.js';

const how = (over: Partial<LanePolicyInputV2>) => sendHowOf(placeApplication(with_(over)));

describe('sendHowOf (T-962 AC 3)', () => {
  it('says "send for you" only when everything allows it', () => {
    expect(sendHowOf(placeApplication(SENDABLE))).toBe('send_for_you');
  });

  it.each([
    ['the route is closed', { systemOpen: false }],
    ['the person has no approval', { cover: not('no_approval') }],
    ['the approval was withdrawn', { cover: not('withdrawn') }],
    ['the profile asks to read each one first', { autonomy: 'one_tap' as const }],
    ['the terms ask for a click', { terms: 'one_click' as const }],
    ['a check needs a person', { interactiveCheckDaysAgo: 2 }],
    ['the company is not confirmed', { companyConfirmed: false }],
    ['a certification is asked', { certification: true }],
  ])('never promises a send when %s', (_name, change) => {
    expect(how(change)).not.toBe('send_for_you');
    expect(how(change)).toBe('fill_you_submit');
  });

  it('keeps one sentence for a profile set to Manual and for a closed route with no adapter', () => {
    expect(how({ autonomy: 'manual' })).toBe('fill_you_submit');
  });

  it('says it cannot fill in a site that is manual only, unsupported, has an assessment, or bars automation', () => {
    expect(how({ ats: { kind: 'workday', adapterReady: true } })).toBe('cannot_fill');
    expect(how({ ats: { kind: 'greenhouse', adapterReady: false } })).toBe('cannot_fill');
    expect(how({ assessmentRequired: true })).toBe('cannot_fill');
    expect(how({ terms: 'manual' })).toBe('cannot_fill');
  });

  it('says it fills each step when the site asks for an account', () => {
    expect(how({ accountRequired: true })).toBe('fill_steps');
  });

  it('answers every reason code with one of the four sentences, never a send', () => {
    for (const code of PLACEMENT_REASON_CODES as readonly PlacementReasonCode[]) {
      const result = sendHowOf({
        outcome: 'click',
        lane: 'one_tap',
        reasons: [{ code, outcome: 'click', category: null, message: '' }],
        provisional: true,
        policyVersion: 'lane-v2',
      });
      expect(['fill_you_submit', 'fill_steps', 'cannot_fill']).toContain(result);
    }
  });

  const placed = (outcome: 'manual' | 'click', code: PlacementReasonCode) =>
    sendHowOf({
      outcome,
      lane: outcome === 'manual' ? 'manual' : 'one_tap',
      reasons: [{ code, outcome, category: null, message: '' }],
      provisional: false,
      policyVersion: 'lane-v2',
    });

  it.each([
    'policy_input_invalid',
    'ats_manual_only',
    'ats_unsupported',
    'assessment_required',
    'form_unknown',
    'terms_bar_automation',
  ] as const)('a manual placement for %s means we cannot fill it in', (code) => {
    expect(placed('manual', code)).toBe('cannot_fill');
    // The same code on a placement that is not manual never says so.
    expect(placed('click', code)).toBe('fill_you_submit');
  });
});

describe('FILL_READY_SYSTEMS (T-962)', () => {
  it('is the one list the matcher, the placer and the job card read, and today it is greenhouse', () => {
    expect([...FILL_READY_SYSTEMS]).toEqual(['greenhouse']);
  });
});
