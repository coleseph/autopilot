/**
 * Lane policy v2 (T-956): one row per rule, with the exact reason the person sees.
 */
import { describe, expect, it } from 'vitest';
import { COVER_REFUSALS, RESERVERS, type LanePolicyInputV2 } from '@autopilot/contracts';
import {
  PLACEMENT_REASON_CODES,
  placeApplication,
  type ClickCategory,
  type PlacementOutcome,
  type PlacementReasonCode,
} from './placement.js';
import { PERSON_SENDS_ROW } from './__tests__/person-sends-row.js';
import { EMPLOYER_REASON_CODES, not, SENDABLE, with_ } from './test-helpers.js';

const RESERVERS_OR_NONE = [...RESERVERS, null] as const;

describe('placeApplication rule table (T-956)', () => {
  // One row per rule: [name, change, outcome, code]
  const ROWS: [
    string,
    Partial<LanePolicyInputV2>,
    PlacementOutcome,
    PlacementReasonCode,
    ClickCategory | null,
    string,
  ][] = [
    [
      'manual-only ATS',
      { ats: { kind: 'workday', adapterReady: true } },
      'manual',
      'ats_manual_only',
      null,
      'Manual: workday applications are done by hand.',
    ],
    [
      'no adapter',
      { ats: { kind: 'greenhouse', adapterReady: false } },
      'manual',
      'ats_unsupported',
      null,
      'Manual: we cannot fill this application form yet.',
    ],
    [
      'unknown ATS',
      { ats: { kind: null, adapterReady: false } },
      'manual',
      'ats_unsupported',
      null,
      'Manual: we cannot fill this application form yet.',
    ],
    [
      'assessment',
      { assessmentRequired: true },
      'manual',
      'assessment_required',
      null,
      'Manual: this application includes an assessment.',
    ],
    [
      'unread form at draft',
      { form: { ...SENDABLE.form, known: false } },
      'manual',
      'form_unknown',
      null,
      'Manual: we could not read this application form.',
    ],
    [
      'terms bar automation',
      { terms: 'manual' },
      'manual',
      'terms_bar_automation',
      'terms',
      'Manual: this site’s terms do not allow automated applications.',
    ],
    [
      'profile set to manual',
      { autonomy: 'manual' },
      'manual',
      'profile_manual',
      'user_choice',
      'Manual: this profile is set to apply by hand.',
    ],
    [
      'draft failed its checks',
      { cover: not('provenance_not_passed') },
      'manual',
      'draft_not_checked',
      null,
      'Manual: the draft has not passed its checks, so it is written again before anything is sent.',
    ],
    [
      'duplicate role',
      { duplicateApplied: true },
      'skip',
      'duplicate_applied',
      null,
      'Skipped: you already applied to this role in another posting.',
    ],
    [
      'duplicate by coverage',
      { cover: not('duplicate') },
      'skip',
      'duplicate_applied',
      null,
      'Skipped: you already applied to this role in another posting.',
    ],
    ['scam', { scam: true }, 'skip', 'scam_flag', null, 'Skipped: this posting looks unsafe.'],
    [
      'scam by coverage',
      { cover: not('scam_flag') },
      'skip',
      'scam_flag',
      null,
      'Skipped: this posting looks unsafe.',
    ],
    [
      'company excluded',
      { companyExcluded: true },
      'skip',
      'company_excluded',
      null,
      'Skipped: you asked us never to apply to this company.',
    ],
    [
      'company excluded by approval',
      { cover: not('company_excluded') },
      'skip',
      'company_excluded',
      null,
      'Skipped: you asked us never to apply to this company.',
    ],
    [
      'job closed',
      { jobOpen: false },
      'skip',
      'job_closed',
      null,
      'Skipped: the job closed before it could be sent.',
    ],
    [
      'weak fit',
      { fit: { score: 50, minimum: 70 } },
      'skip',
      'weak_match',
      null,
      'Skipped: fit 50 is below your minimum of 70.',
    ],
    [
      'weak by approval minimum',
      { cover: not('below_min_fit') },
      'skip',
      'weak_match',
      null,
      'Skipped: the fit is below the minimum you set.',
    ],
    [
      'user-reserved, below the approval minimum',
      { reservedBy: 'user', cover: not('below_min_fit') },
      'click',
      'not_in_approval',
      'user_choice',
      'One click: this is outside what you approved for automatic sending.',
    ],
    [
      'no fit yet',
      { fit: { score: null, minimum: 70 } },
      'wait',
      'fit_pending',
      null,
      'Waiting: this job has no fit score yet.',
    ],
    [
      'profile cap reached',
      { dailyRemaining: 0 },
      'wait',
      'daily_limit',
      null,
      'Waiting: today’s limit is reached. It goes out tomorrow if the job is still open.',
    ],
    [
      'approval limit reached',
      { cover: not('daily_limit_reached') },
      'wait',
      'daily_limit',
      null,
      'Waiting: today’s limit is reached. It goes out tomorrow if the job is still open.',
    ],
    [
      'knockout question',
      { knockoutUnknowns: 2 },
      'ask',
      'knockout',
      null,
      'We need your answer to 2 eligibility questions once.',
    ],
    [
      'untrusted mapping',
      { form: { ...SENDABLE.form, untrustedRequiredFields: 1 } },
      'ask',
      'confirm_mapping',
      null,
      'Check what 1 question on this form is asking. We remember it.',
    ],
    [
      'low confidence',
      { form: { ...SENDABLE.form, minRequiredConfidence: 0.8 } },
      'ask',
      'confirm_mapping',
      null,
      'Check what 1 question on this form is asking. We remember it.',
    ],
    [
      'new question',
      { form: { ...SENDABLE.form, unknownRequiredFields: 3 } },
      'ask',
      'new_question',
      null,
      'Answer 3 new questions once. We reuse the answer next time.',
    ],
    [
      'risky unconfirmed',
      { riskyIntents: [{ intent: 'sponsorship', confirmed: false }] },
      'ask',
      'risky_answer',
      null,
      'Confirm your answer to sponsorship. We never guess these.',
    ],
    [
      'risky by coverage',
      { cover: not('unconfirmed_risky_answer') },
      'ask',
      'risky_answer',
      null,
      'Confirm your answer to a sensitive question. We never guess these.',
    ],
    [
      'terms need a person',
      { terms: 'one_click' },
      'click',
      'terms_need_person',
      'terms',
      'One click: this site’s terms need you to send it yourself.',
    ],
    [
      'interactive check 3 days ago',
      { interactiveCheckDaysAgo: 3 },
      'click',
      'interactive_check',
      'check',
      'One click: this site showed a check that needs a person 3 days ago.',
    ],
    [
      'account',
      { accountRequired: true },
      'click',
      'account_required',
      'account',
      'One click: this site needs you to sign in or create an account.',
    ],
    [
      'certification',
      { certification: true },
      'click',
      'certification_question',
      'certification',
      'One click: the form asks you to certify this application.',
    ],
    [
      'certification by coverage',
      { cover: not('certification_question') },
      'click',
      'certification_question',
      'certification',
      'One click: the form asks you to certify this application.',
    ],
    [
      'a board nobody confirmed (T-894 D5)',
      { companyConfirmed: false },
      'click',
      'company_unconfirmed',
      'user_choice',
      'One click: you added this page and we have not confirmed it belongs to this company.',
    ],
    [
      'company the person hides from (T-969 D11)',
      { cover: not('company_blocked') },
      'click',
      'company_blocked',
      'user_choice',
      'One click: you hide your profile from this company. Send this one yourself if you want to.',
    ],
    [
      'new employer in the app (T-969 condition 2)',
      { cover: not('org_new') },
      'click',
      'org_new',
      'user_choice',
      'One click: this employer joined recently, so you send to it yourself for now.',
    ],
    [
      'profile reviews',
      { autonomy: 'one_tap' },
      'click',
      'review_chosen',
      'user_choice',
      'One click: you chose to review applications before they are sent.',
    ],
    [
      'no approval',
      { cover: not('no_approval') },
      'click',
      'review_chosen',
      'user_choice',
      'One click: you chose to review applications before they are sent.',
    ],
    [
      'withdrawn approval',
      { cover: not('withdrawn') },
      'click',
      'review_chosen',
      'user_choice',
      'One click: you chose to review applications before they are sent.',
    ],
    [
      'outdated approval text',
      { cover: not('outdated_text') },
      'click',
      'not_in_approval',
      'user_choice',
      'One click: this is outside what you approved for automatic sending.',
    ],
    [
      'profile outside approval',
      { cover: not('profile_not_covered') },
      'click',
      'not_in_approval',
      'user_choice',
      'One click: this is outside what you approved for automatic sending.',
    ],
    [
      'answer group outside approval',
      { cover: not('answer_group_not_covered') },
      'click',
      'not_in_approval',
      'user_choice',
      'One click: this is outside what you approved for automatic sending.',
    ],
    [
      'approval unreadable',
      { cover: not('approval_unreadable') },
      'click',
      'not_in_approval',
      'user_choice',
      'One click: this is outside what you approved for automatic sending.',
    ],
    [
      'deployment off',
      { autoAvailable: false },
      'click',
      'system_not_open',
      'rollout',
      'One click: automatic sending is not open on greenhouse yet.',
    ],
    [
      'system switch off',
      { systemOpen: false },
      'click',
      'system_not_open',
      'rollout',
      'One click: automatic sending is not open on greenhouse yet.',
    ],
    [
      'system with no automatic route',
      { ats: { kind: 'bamboohr', adapterReady: true } },
      'click',
      'system_not_open',
      'rollout',
      'One click: automatic sending is not open on bamboohr yet.',
    ],
    PERSON_SENDS_ROW,
  ];

  it.each(ROWS)('T-956 AC 1: %s', (_n, over, outcome, code, category, message) => {
    const p = placeApplication(with_(over));
    expect(p.outcome).toBe(outcome);
    expect(p.reasons).toContainEqual({ code, outcome, category, message });
  });

  it('every reason code has a row, and every row is reachable', () => {
    // The employer reasons have their rows in placement.employer.test.ts.
    const covered = new Set([
      ...ROWS.map((r) => r[3]),
      'policy_input_invalid',
      ...EMPLOYER_REASON_CODES,
    ]);
    expect([...PLACEMENT_REASON_CODES].filter((c) => !covered.has(c))).toEqual([]);
  });

  it('no coverage refusal is ever sent, whoever reserved the application', () => {
    // Exhaustive: every refusal x every reserver, with everything else set to "would send".
    for (const r of COVER_REFUSALS)
      for (const reservedBy of RESERVERS_OR_NONE) {
        expect(
          placeApplication(with_({ reservedBy, cover: not(r) })).outcome,
          `${r} / ${String(reservedBy)}`,
        ).not.toBe('send');
      }
  });
});
