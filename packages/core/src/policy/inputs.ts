/**
 * Building lane policy inputs (T-310 part 2). Pure: callers load the facts, these functions shape
 * them. Anything the caller could not load stays at its fail-closed value, so a gap can only
 * lower the lane.
 */
import type { LanePolicyInput } from '@autopilot/contracts';
import type { EffectiveSettings } from '../profiles/setting.js';

/** Default daily Auto cap (ADR-0003). A profile's daily cap may lower it, never raise it. */
export const AUTO_DAILY_CAP = 5;

export interface ProfileLaneContext {
  /** Settings after inheritance (profile, then user default, then system default). */
  readonly settings: EffectiveSettings;
  /**
   * The profile itself is set to Auto. Only that path needs step-up MFA (profiles API), so an
   * Auto inherited from the user default does not count as confirmed.
   */
  readonly autoConfirmedOnProfile: boolean;
  /** Applications this user submitted in the Auto lane today. */
  readonly autoSubmittedToday: number;
  /** Auto is switched on for this deployment (false until T-409 passes its gate). */
  readonly autoAvailable: boolean;
}

export interface JobLaneContext {
  /** `company_boards.ats` for the job's board, or null when the job has no known board. */
  readonly ats: string | null;
  /** A fill adapter for this ATS is shipped and enabled. */
  readonly adapterReady: boolean;
  /** Days since this user last met a challenge on the job's board; null if never. */
  readonly daysSinceChallenge: number | null;
  /** The job's board is confirmed as the company's (T-894 D5); false when it is not or unknown. */
  readonly companyConfirmed: boolean;
}

export function autoCapRemaining(p: ProfileLaneContext): number {
  const cap = Math.min(AUTO_DAILY_CAP, p.settings.dailyCap);
  return Math.max(0, cap - p.autoSubmittedToday);
}

/**
 * Input for the `match` stage: the form is not read yet, so the lane is provisional (at most
 * One-tap). Account, assessment and risky-intent facts come from the form at the draft stage.
 */
export function matchStageLaneInput(
  p: ProfileLaneContext,
  job: JobLaneContext,
  fit: { readonly score: number | null; readonly knockoutUnknowns: number },
): LanePolicyInput {
  return {
    stage: 'match',
    ats: { kind: job.ats, adapterReady: job.adapterReady },
    accountRequired: false,
    assessmentRequired: false,
    form: {
      known: false,
      unknownRequiredFields: 0,
      untrustedRequiredFields: 0,
      minRequiredConfidence: null,
    },
    riskyIntents: [],
    knockoutUnknowns: fit.knockoutUnknowns,
    daysSinceChallenge: job.daysSinceChallenge,
    companyConfirmed: job.companyConfirmed,
    autonomy: p.settings.autonomy,
    autoAvailable: p.autoAvailable,
    autoConfirmed: p.autoConfirmedOnProfile && p.settings.autonomy === 'auto',
    autoCapRemaining: autoCapRemaining(p),
    fit: { score: fit.score, threshold: p.settings.fitThreshold },
  };
}

/** What the submit-stage re-check reads beyond the profile and job contexts (T-409 section 7). */
export interface SubmitStageFacts {
  readonly form: {
    readonly unknownRequiredFields: number;
    readonly untrustedRequiredFields: number;
    readonly minRequiredConfidence: number | null;
  };
  readonly riskyIntents: readonly { readonly intent: string; readonly confirmed: boolean }[];
  /** Eligibility questions the match flagged and the user has not answered. */
  readonly knockoutUnknowns: number;
  readonly fitScore: number | null;
}

/**
 * Input for the `submit` stage, run again at the click with today's cap, flag and challenge
 * history. The form is known (the runner is on it); an account or assessment wall is never
 * assumed away here because the runner aborts on any sign-in page (challenge).
 */
export function submitStageLaneInput(
  p: ProfileLaneContext,
  job: JobLaneContext,
  facts: SubmitStageFacts,
): LanePolicyInput {
  return {
    stage: 'submit',
    ats: { kind: job.ats, adapterReady: job.adapterReady },
    accountRequired: false,
    assessmentRequired: false,
    form: { known: true, ...facts.form },
    riskyIntents: [...facts.riskyIntents],
    knockoutUnknowns: facts.knockoutUnknowns,
    daysSinceChallenge: job.daysSinceChallenge,
    companyConfirmed: job.companyConfirmed,
    autonomy: p.settings.autonomy,
    autoAvailable: p.autoAvailable,
    autoConfirmed: p.autoConfirmedOnProfile && p.settings.autonomy === 'auto',
    autoCapRemaining: autoCapRemaining(p),
    fit: { score: facts.fitScore, threshold: p.settings.fitThreshold },
  };
}
