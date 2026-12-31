/**
 * Lane policy v2 at the send (T-956 part 4, docs/design/T-956.md section 6, "Submit stage"). Pure:
 * the caller loads the facts inside the send transaction, under the approval row lock (D10), and
 * these functions shape them for `placeApplication` and say what to do with its answer.
 *
 * Anything the caller could not load stays at the value that stops the send. `accountRequired` and
 * `assessmentRequired` are never assumed here: the form was filled before the click, and the runner
 * aborts on any sign-in page or challenge on its own.
 */
import type {
  Lane,
  LanePolicyInputV2,
  Reserver,
  SystemSkipReason,
  TermsVerdict,
} from '@autopilot/contracts';
import { SYSTEM_SKIP_REASONS } from '@autopilot/contracts';
import { HARD_DAILY_CEILING } from '../profiles/limits.js';
import type { SendCoverage } from './approval.js';
import type { Placement } from './placement.js';

export interface SendStageFacts {
  readonly ats: { readonly kind: string | null; readonly adapterReady: boolean };
  readonly form: {
    readonly unknownRequiredFields: number;
    readonly untrustedRequiredFields: number;
    readonly minRequiredConfidence: number | null;
  };
  readonly riskyIntents: readonly { readonly intent: string; readonly confirmed: boolean }[];
  /** Eligibility questions the match flagged and the person has not answered. */
  readonly knockoutUnknowns: number;
  /** The profile's autonomy after inheritance. */
  readonly autonomy: Lane;
  /**
   * This person may send automatically on this hiring system now: the T-959 switch for a live
   * target, read in the same transaction. It answers `autoAvailable` and `systemOpen` together.
   */
  readonly routeOpen: boolean;
  readonly terms: TermsVerdict;
  /** Days since a check stopped a run of this person on the job's board; null if never. */
  readonly interactiveCheckDaysAgo: number | null;
  /** `coversSend`, read under the approval row lock. */
  readonly cover: SendCoverage;
  readonly reservedBy: Reserver;
  /** `sendsLeftToday`. */
  readonly dailyRemaining: number;
  readonly jobOpen: boolean;
  /** Another copy of this role already went out for this person (T-952, condition 4). */
  readonly duplicateApplied: boolean;
  readonly scam: boolean;
  readonly companyExcluded: boolean;
  /** The job's board is confirmed as the company's (T-894 D5). */
  readonly companyConfirmed: boolean;
  /** `minimum` is the profile's threshold; the approval's own minimum is checked in `cover`. */
  readonly fit: { readonly score: number | null; readonly minimum: number };
}

export function sendStagePlacementInput(f: SendStageFacts): LanePolicyInputV2 {
  return {
    stage: 'submit',
    ats: { kind: f.ats.kind, adapterReady: f.ats.adapterReady },
    accountRequired: false,
    assessmentRequired: false,
    form: { known: true, ...f.form },
    riskyIntents: [...f.riskyIntents],
    knockoutUnknowns: f.knockoutUnknowns,
    autonomy: f.autonomy,
    autoAvailable: f.routeOpen,
    systemOpen: f.routeOpen,
    terms: f.terms,
    interactiveCheckDaysAgo: f.interactiveCheckDaysAgo,
    cover: f.cover.covered ? { covered: true } : { covered: false, reason: f.cover.reason },
    // A certifying question on the form is found by `coversSend` (`certification_question`).
    certification: false,
    reservedBy: f.reservedBy,
    dailyRemaining: f.dailyRemaining,
    jobOpen: f.jobOpen,
    duplicateApplied: f.duplicateApplied,
    scam: f.scam,
    companyExcluded: f.companyExcluded,
    companyConfirmed: f.companyConfirmed,
    fit: { score: f.fit.score, minimum: f.fit.minimum },
  };
}

/**
 * Sends left today under the profile and plan caps (`dailyRemaining`); the approval's own daily
 * limit is checked by `coversSend`. `sentToday` counts `start_submit` events of the UTC day, read
 * under the approval row lock, so two sends can not both take the last one.
 *
 * What the placer reserved is held by the profile's daily cap and the plan's ceiling. What the
 * person reserved themselves is held by the plan's ceiling alone (second reviewer on #785):
 * otherwise their own choice would wait until tomorrow behind the automatic sends of the day.
 * A plan limit may lower the ceiling and never raise it. The v1 cap of five Auto sends a day is
 * gone: the approval's daily limit replaced it (ADR-0033).
 */
export function sendsLeftToday(input: {
  readonly reservedBy: Reserver;
  readonly profileDailyCap: number;
  readonly sentToday: { readonly user: number; readonly profile: number };
  readonly hardDaily?: number;
}): number {
  const ceiling = Math.min(input.hardDaily ?? HARD_DAILY_CEILING, HARD_DAILY_CEILING);
  const plan = ceiling - input.sentToday.user;
  const left =
    input.reservedBy === 'user'
      ? plan
      : Math.min(plan, input.profileDailyCap - input.sentToday.profile);
  return Number.isInteger(left) ? Math.max(left, 0) : 0;
}

/** What the send transaction does with a placement: start the submit, or move the application. */
export type SendStageMove =
  | { readonly kind: 'send' }
  | { readonly kind: 'move'; readonly event: 'defer_send'; readonly reason: 'daily_limit' }
  | { readonly kind: 'move'; readonly event: 'skip'; readonly reason: SystemSkipReason }
  | { readonly kind: 'move'; readonly event: 'demote_lane'; readonly reason: 'lane_policy' };

const REVIEW: SendStageMove = { kind: 'move', event: 'demote_lane', reason: 'lane_policy' };
const SKIPS: ReadonlySet<string> = new Set(SYSTEM_SKIP_REASONS);

/**
 * `send` starts the submit. `skip` skips with the first skip reason in rule order. `wait` defers to
 * the next day, which the state machine allows only for the daily limit; a wait for any other
 * reason, and `click` and `manual`, go to the person's review. `ask` goes to review as well until
 * part 4b asks the question once and sends afterwards. Nothing but `send` ever starts a submit.
 */
export function sendStageMove(placement: Placement): SendStageMove {
  switch (placement.outcome) {
    case 'send':
      return { kind: 'send' };
    case 'skip': {
      const first = placement.reasons.find((r) => r.outcome === 'skip' && SKIPS.has(r.code));
      return first === undefined
        ? REVIEW
        : { kind: 'move', event: 'skip', reason: first.code as SystemSkipReason };
    }
    case 'wait':
      return placement.reasons.some((r) => r.code === 'daily_limit')
        ? { kind: 'move', event: 'defer_send', reason: 'daily_limit' }
        : REVIEW;
    default:
      return REVIEW;
  }
}
