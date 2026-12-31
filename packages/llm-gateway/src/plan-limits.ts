/**
 * A user's daily model limits from their plan (T-980 D2). The numbers are computed from the plan's
 * daily application cap, never typed per plan, so a later catalog version or a hand-made plan is
 * right without a deploy. Every constant is an estimate until the first live run (ADR-0018): the
 * cost report checks DRAFT_COST_MICROS against the ledger (D7).
 */
import { loadEntitlements, type DataAccess } from '@autopilot/db';
import type { UserLimits, UserLimitsPort } from './budget.js';

/** The upper end of the estimate for one application (resume, letter, answers): $0.08. */
export const DRAFT_COST_MICROS = 80_000;
/** Retries after an answer that fails the checks: x1.25 (as a fraction, to keep integers). */
export const DRAFT_RETRY_NUM = 5;
export const DRAFT_RETRY_DEN = 4;
/** Other things a person asks for: reading a resume, stories, interview practice: $0.20. */
export const PEOPLE_EXTRA_MICROS = 200_000;
/** A hold is a call's worst case, so the last resume and letter need room for it: $0.30. */
export const PEOPLE_HEADROOM_MICROS = 300_000;
/** The background share is the same for every plan: about 100 emails a day the rules could not sort. */
export const BACKGROUND_SHARE_MICROS = 500_000;
/** Inside the $10 bound the SQL function enforces. */
export const USER_LIMIT_CEILING_MICROS = 8_000_000;

export function userLimitsForDailyCap(dailyCap: number): UserLimits {
  if (!Number.isSafeInteger(dailyCap) || dailyCap < 0) throw new Error('bad daily cap');
  const people =
    Math.ceil((dailyCap * DRAFT_COST_MICROS * DRAFT_RETRY_NUM) / DRAFT_RETRY_DEN) +
    PEOPLE_EXTRA_MICROS +
    PEOPLE_HEADROOM_MICROS;
  return {
    peopleMicros: Math.min(people, USER_LIMIT_CEILING_MICROS),
    backgroundMicros: BACKGROUND_SHARE_MICROS,
  };
}

/**
 * Reads the plan in the user's own short transaction. If the plan cannot be read this throws and the
 * gateway refuses the call (`budget_unavailable`): falling back to Free would be closed too, but it
 * would tell a paying person that their allowance is used up.
 */
export function createPlanLimits(data: DataAccess): UserLimitsPort {
  return {
    async forUser(userId) {
      const e = await data.withUserTx(userId, (tx) => loadEntitlements(tx, userId));
      return userLimitsForDailyCap(e.dailyCap);
    },
  };
}
