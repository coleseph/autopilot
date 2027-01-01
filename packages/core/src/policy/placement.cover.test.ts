/**
 * Lane policy v2 (T-956): each coverage refusal maps to exactly one placement reason. Split from
 * placement.table.test.ts, which holds one row per rule.
 */
import { describe, expect, it } from 'vitest';
import { COVER_REFUSALS, RESERVERS, type CoverRefusal } from '@autopilot/contracts';
import { placeApplication, type PlacementReasonCode } from './placement.js';
import { not, with_ } from './test-helpers.js';

const RESERVERS_OR_NONE = [...RESERVERS, null] as const;

describe('placeApplication coverage refusals (T-956)', () => {
  it('each coverage refusal gives exactly one reason, and only the person’s minimum fit depends on who reserved it', () => {
    const ONE: Record<CoverRefusal, PlacementReasonCode> = {
      no_approval: 'review_chosen',
      withdrawn: 'review_chosen',
      outdated_text: 'not_in_approval',
      profile_not_covered: 'not_in_approval',
      answer_group_not_covered: 'not_in_approval',
      approval_unreadable: 'not_in_approval',
      // T-821: a click is offered, and the submit path refuses it until the form is read.
      form_being_read: 'not_in_approval',
      provenance_not_passed: 'draft_not_checked',
      duplicate: 'duplicate_applied',
      scam_flag: 'scam_flag',
      company_excluded: 'company_excluded',
      below_min_fit: 'weak_match',
      daily_limit_reached: 'daily_limit',
      unconfirmed_risky_answer: 'risky_answer',
      certification_question: 'certification_question',
      company_blocked: 'company_blocked',
      employer_unanswered: 'employer_unanswered',
      employer_never: 'employer_never',
      employer_uncertain: 'employer_uncertain',
      org_new: 'org_new',
    };
    for (const r of COVER_REFUSALS)
      for (const reservedBy of RESERVERS_OR_NONE) {
        const want = r === 'below_min_fit' && reservedBy === 'user' ? 'not_in_approval' : ONE[r];
        expect(
          placeApplication(with_({ reservedBy, cover: not(r) })).reasons.map((x) => x.code),
          `${r} / ${String(reservedBy)}`,
        ).toEqual([want]);
      }
  });
});
