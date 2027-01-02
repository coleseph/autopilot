/**
 * Lane policy (T-310, doc 04 section 5, ADR-0003). A pure, deterministic function that places a
 * job in Auto, One-tap or Manual and says why, in words the user sees.
 *
 * Every rule is checked and every failing rule is reported, in rule order, so the UI can show
 * everything that would move the job up. The first failing rule decides the lane; a job is Auto
 * only when no rule fails. Input that does not validate, or any error, fails closed to Manual
 * (T-310 S1, ASVS V16.5.3).
 *
 * The same function runs when a match is scored (the lane is stored on `matches` with
 * `policyVersion`) and again at submit time, inside SubmitGate (T-008), over fresh inputs.
 */
import {
  isPersonSendsSystem,
  LanePolicyInputSchema,
  type Lane,
  type LanePolicyInput,
} from '@autopilot/contracts';

/** Bump when any rule, threshold or message changes; stored on every match. */
export const LANE_POLICY_VERSION = 'lane-v1';

/** ATS the Auto lane may submit to (D-02); matches SubmitGate's AUTO_SUBMIT_DOMAINS. */
export const AUTO_ATS: ReadonlySet<string> = new Set(['greenhouse', 'lever', 'ashby']);
/** ATS that are always Manual (ADR-0003): no assisted fill, ever. */
export const MANUAL_ONLY_ATS: ReadonlySet<string> = new Set(['workday', 'icims', 'taleo']);
/** Every required field must map at least this confidently for Auto. */
export const AUTO_MIN_CONFIDENCE = 0.95;
/** A challenge on the board within this many days keeps it out of Auto. */
export const CHALLENGE_COOLDOWN_DAYS = 30;

export const LANE_REASON_CODES = [
  // Manual
  'policy_input_invalid',
  'person_sends',
  'account_required',
  'ats_manual_only',
  'ats_unsupported',
  'assessment_required',
  'form_unknown',
  'unknown_required_fields',
  'risky_unanswered',
  'profile_manual',
  // One-tap
  'knockout_unanswered',
  'profile_one_tap',
  'auto_unavailable',
  'auto_not_confirmed',
  'company_unconfirmed',
  'ats_not_auto',
  'form_not_checked',
  'mapping_unconfirmed',
  'low_confidence',
  'recent_challenge',
  'auto_cap_reached',
  'fit_unscored',
  'fit_below_threshold',
] as const;
export type LaneReasonCode = (typeof LANE_REASON_CODES)[number];

export interface LaneReason {
  readonly code: LaneReasonCode;
  /** The highest lane this rule allows. */
  readonly lane: Exclude<Lane, 'auto'>;
  /** User-visible sentence. Built only from enums, numbers and intent keys. */
  readonly message: string;
}

export interface LaneDecision {
  readonly lane: Lane;
  /** Every failing rule, in rule order; empty only for Auto. The first one decided the lane. */
  readonly reasons: readonly LaneReason[];
  readonly policyVersion: string;
}

/** Shown for a system where the person sends (T-754). It promises no filling: the switch may be off. */
export const PERSON_SENDS_MESSAGE = 'Manual: on this site you send the application yourself.';

const RANK: Readonly<Record<Lane, number>> = { manual: 0, one_tap: 1, auto: 2 };

type Rule = (i: LanePolicyInput) => LaneReason | null;

const manual = (code: LaneReasonCode, message: string): LaneReason => ({
  code,
  lane: 'manual',
  message,
});
const oneTap = (code: LaneReasonCode, message: string): LaneReason => ({
  code,
  lane: 'one_tap',
  message,
});
const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;

/** Rules in evaluation order (doc 04 section 5). Manual rules first, then One-tap rules. */
const RULES: readonly Rule[] = [
  // T-754 D2, ADR-0040: on these systems the person sends, whatever every other input says.
  (i) => (isPersonSendsSystem(i.ats.kind) ? manual('person_sends', PERSON_SENDS_MESSAGE) : null),
  (i) =>
    i.accountRequired
      ? manual('account_required', 'Manual: this site needs you to create an account or sign in.')
      : null,
  (i) =>
    i.ats.kind !== null && MANUAL_ONLY_ATS.has(i.ats.kind)
      ? manual('ats_manual_only', `Manual: ${i.ats.kind} applications are done by hand.`)
      : null,
  (i) =>
    (i.ats.kind === null || !i.ats.adapterReady) &&
    !(i.ats.kind !== null && MANUAL_ONLY_ATS.has(i.ats.kind))
      ? manual('ats_unsupported', 'Manual: we cannot fill this application form yet.')
      : null,
  (i) =>
    i.assessmentRequired
      ? manual('assessment_required', 'Manual: this application includes an assessment.')
      : null,
  // Before drafting the form may simply not be read yet: provisional, and never Auto (below).
  (i) =>
    !i.form.known && i.stage !== 'match'
      ? manual('form_unknown', 'Manual: we could not read this application form.')
      : null,
  (i) =>
    i.form.unknownRequiredFields > 0
      ? manual(
          'unknown_required_fields',
          `Manual until answered: ${plural(i.form.unknownRequiredFields, 'required question needs', 'required questions need')} your answer.`,
        )
      : null,
  (i) => {
    const open = [...new Set(i.riskyIntents.filter((r) => !r.confirmed).map((r) => r.intent))];
    if (open.length === 0) return null;
    open.sort();
    return manual(
      'risky_unanswered',
      `Manual until answered: confirm your answer to ${open.join(', ')}.`,
    );
  },
  (i) =>
    i.autonomy === 'manual'
      ? manual('profile_manual', 'Manual: this profile is set to apply by hand.')
      : null,
  (i) =>
    i.knockoutUnknowns > 0
      ? oneTap(
          'knockout_unanswered',
          `One-tap: ${plural(i.knockoutUnknowns, 'eligibility question', 'eligibility questions')} for you to check.`,
        )
      : null,
  (i) =>
    i.autonomy === 'one_tap'
      ? oneTap('profile_one_tap', 'One-tap: this profile asks you to review before submitting.')
      : null,
  (i) =>
    !i.autoAvailable
      ? oneTap('auto_unavailable', 'One-tap: automatic submission is not available yet.')
      : null,
  (i) =>
    !i.autoConfirmed
      ? oneTap('auto_not_confirmed', 'One-tap: turn on Auto for this profile to skip review.')
      : null,
  (i) =>
    !i.companyConfirmed
      ? oneTap(
          'company_unconfirmed',
          'One-tap: you added this page and we have not confirmed it belongs to this company.',
        )
      : null,
  (i) =>
    i.ats.kind === null || !AUTO_ATS.has(i.ats.kind)
      ? oneTap('ats_not_auto', 'One-tap: Auto works only on Greenhouse, Lever and Ashby.')
      : null,
  (i) =>
    !i.form.known && i.stage === 'match'
      ? oneTap(
          'form_not_checked',
          'One-tap for now: we check the application form when we draft it.',
        )
      : null,
  (i) =>
    i.form.untrustedRequiredFields > 0
      ? oneTap(
          'mapping_unconfirmed',
          'One-tap: some answers come from a new form we have not confirmed yet.',
        )
      : null,
  (i) =>
    i.form.minRequiredConfidence !== null && i.form.minRequiredConfidence < AUTO_MIN_CONFIDENCE
      ? oneTap('low_confidence', 'One-tap: we are not sure enough about every answer.')
      : null,
  (i) =>
    i.daysSinceChallenge !== null && i.daysSinceChallenge < CHALLENGE_COOLDOWN_DAYS
      ? oneTap(
          'recent_challenge',
          `One-tap: this board showed a verification check ${plural(i.daysSinceChallenge, 'day', 'days')} ago.`,
        )
      : null,
  (i) =>
    i.autoCapRemaining <= 0
      ? oneTap('auto_cap_reached', 'One-tap: today’s Auto limit is reached.')
      : null,
  (i) =>
    i.fit.score === null ? oneTap('fit_unscored', 'One-tap: this job has no fit score yet.') : null,
  (i) =>
    i.fit.score !== null && i.fit.score < i.fit.threshold
      ? oneTap(
          'fit_below_threshold',
          `One-tap: fit ${String(Math.round(i.fit.score))} is below your Auto threshold of ${String(Math.round(i.fit.threshold))}.`,
        )
      : null,
];

const FAIL_CLOSED: LaneDecision = Object.freeze({
  lane: 'manual',
  reasons: Object.freeze([
    manual('policy_input_invalid', 'Manual: we could not check this application safely.'),
  ]),
  policyVersion: LANE_POLICY_VERSION,
});

/** Places one job. Never throws: anything unexpected is Manual. */
export function classifyLane(input: unknown): LaneDecision {
  try {
    const parsed = LanePolicyInputSchema.safeParse(input);
    if (!parsed.success) return FAIL_CLOSED;
    const reasons = RULES.map((rule) => rule(parsed.data)).filter(
      (r): r is LaneReason => r !== null,
    );
    const lane = reasons.reduce<Lane>((l, r) => lowerLane(l, r.lane), 'auto');
    return { lane, reasons, policyVersion: LANE_POLICY_VERSION };
  } catch {
    return FAIL_CLOSED;
  }
}

/** The stricter of two lanes (Manual < One-tap < Auto). */
export function lowerLane(a: Lane, b: Lane): Lane {
  return RANK[a] <= RANK[b] ? a : b;
}

/** True when `a` is at least as permissive as `b`. */
export function laneAtLeast(a: Lane, b: Lane): boolean {
  return RANK[a] >= RANK[b];
}
