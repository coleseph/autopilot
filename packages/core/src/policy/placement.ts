/**
 * Lane policy v2 (T-956, ADR-0033, docs/design/T-956.md). A pure, deterministic function that
 * says what happens to one application: send it, ask for one click, leave it Manual, skip it, wait,
 * or ask the person one question once. Every outcome carries reasons in words the person sees.
 *
 * A click is left only for a closed set of reasons, each with a category: the site's terms, a check
 * that needs a person, an account, a certification about this application, the person's own choice
 * to review, or a hiring system that is not open for automatic sending (`rollout`, reported apart
 * from the five legal reasons). Every other v1 One-tap reason became skip, wait or ask once.
 *
 * Rule classes run in a fixed order: Manual, skip, wait, ask, click. Every failing rule is
 * reported in that order and the first class with one decides; with none the outcome is send.
 * Input that does not validate, or any error, fails closed to Manual, as in v1.
 *
 * v1 (`classifyLane`) stays in use until the callers move over (design section 10, part 4).
 */
import {
  isPersonSendsSystem,
  LanePolicyInputV2Schema,
  type CoverRefusal,
  type Lane,
  type LanePolicyInputV2,
} from '@autopilot/contracts';
import {
  AUTO_ATS,
  AUTO_MIN_CONFIDENCE,
  CHALLENGE_COOLDOWN_DAYS,
  MANUAL_ONLY_ATS,
  PERSON_SENDS_MESSAGE,
} from './lane.js';

/** Stored on every placement made by this function. */
export const LANE_POLICY_V2_VERSION = 'lane-v2';

export const PLACEMENT_OUTCOMES = ['send', 'click', 'manual', 'skip', 'wait', 'ask'] as const;
export type PlacementOutcome = (typeof PLACEMENT_OUTCOMES)[number];

/** Why a person is asked for a click. `rollout` is not a legal reason and is counted apart. */
export const CLICK_CATEGORIES = [
  'terms',
  'check',
  'account',
  'certification',
  'user_choice',
  'rollout',
] as const;
export type ClickCategory = (typeof CLICK_CATEGORIES)[number];
/** The categories ADR-0033 keeps a click for: everything except `rollout`. */
export const LEGAL_CLICK_CATEGORIES: readonly ClickCategory[] = CLICK_CATEGORIES.filter(
  (c) => c !== 'rollout',
);

export const PLACEMENT_REASON_CODES = [
  // Manual
  'policy_input_invalid',
  'person_sends',
  'ats_manual_only',
  'ats_unsupported',
  'assessment_required',
  'form_unknown',
  'terms_bar_automation',
  'profile_manual',
  'draft_not_checked',
  // Skip
  'duplicate_applied',
  'scam_flag',
  'company_excluded',
  'job_closed',
  'weak_match',
  // Wait
  'fit_pending',
  'daily_limit',
  // Ask once
  'knockout',
  'confirm_mapping',
  'new_question',
  'risky_answer',
  // Click
  'terms_need_person',
  'interactive_check',
  'account_required',
  'certification_question',
  'employer_unanswered',
  'employer_never',
  'employer_uncertain',
  'company_unconfirmed',
  'company_blocked',
  'org_new',
  'review_chosen',
  'not_in_approval',
  'system_not_open',
] as const;
export type PlacementReasonCode = (typeof PLACEMENT_REASON_CODES)[number];

export interface PlacementReason {
  readonly code: PlacementReasonCode;
  readonly outcome: Exclude<PlacementOutcome, 'send'>;
  /** Set on every click reason, and on the Manual reasons that come from terms or a choice. */
  readonly category: ClickCategory | null;
  /** User-visible sentence, built only from enums, numbers and intent keys. */
  readonly message: string;
}

export interface Placement {
  readonly outcome: PlacementOutcome;
  /**
   * The lane once nothing is left to skip, wait for or ask: Manual if a Manual rule failed,
   * One-tap if a click rule failed, else Auto. Stored in `applications.lane`.
   */
  readonly lane: Lane;
  /** Every failing rule, in rule order. Empty only for `send`. */
  readonly reasons: readonly PlacementReason[];
  /** At the match stage the form is not read yet, so the outcome is provisional. */
  readonly provisional: boolean;
  readonly policyVersion: string;
}

const CLASS_ORDER: readonly Exclude<PlacementOutcome, 'send'>[] = [
  'manual',
  'skip',
  'wait',
  'ask',
  'click',
];

const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;
const round = (n: number) => String(Math.round(n));

function reason(
  code: PlacementReasonCode,
  outcome: PlacementReason['outcome'],
  message: string,
  category: ClickCategory | null = null,
): PlacementReason {
  return { code, outcome, category, message };
}

const refused = (i: LanePolicyInputV2, ...codes: CoverRefusal[]) =>
  !i.cover.covered && codes.includes(i.cover.reason);

/** The hiring system's name for the ATS lookups; '' matches no list. */
const atsName = (i: LanePolicyInputV2): string => i.ats.kind ?? '';

/** A job an employer wrote in the app: applying to it happens in the app, whoever sends. */
const inApp = (i: LanePolicyInputV2): boolean => atsName(i) === 'autopilot';

/** The systems v1 allowed, and jobs written in the app, which are delivered in it (T-969 D4). */
const sendsAutomatically = (ats: string) => AUTO_ATS.has(ats) || ats === 'autopilot';

/** A weak or unscored fit holds back only what the placer chose, never what the person reserved. */
const placerDecides = (i: LanePolicyInputV2) => i.reservedBy !== 'user';

/**
 * Coverage refusals that an earlier rule turns into Manual, skip, wait, ask or a review click.
 * `below_min_fit` is placed as a skip only when the placer reserved the application; one the
 * person reserved stays outside their approval, so it falls to `not_in_approval`.
 */
const PLACED_REFUSALS: ReadonlySet<CoverRefusal> = new Set<CoverRefusal>([
  'provenance_not_passed',
  'duplicate',
  'scam_flag',
  'company_excluded',
  'below_min_fit',
  'daily_limit_reached',
  'unconfirmed_risky_answer',
  'certification_question',
  'employer_unanswered',
  'employer_never',
  'employer_uncertain',
  'company_blocked',
  'org_new',
  'no_approval',
  'withdrawn',
]);

const placedElsewhere = (i: LanePolicyInputV2, r: CoverRefusal) =>
  PLACED_REFUSALS.has(r) && (r !== 'below_min_fit' || placerDecides(i));

type Rule = (i: LanePolicyInputV2) => PlacementReason | null;

/** Rules in evaluation order (design sections 1 to 4). */
const RULES: readonly Rule[] = [
  // ---- T-754 D2, ADR-0040: on these systems the person sends, whatever every other input says.
  (i) =>
    isPersonSendsSystem(i.ats.kind) ? reason('person_sends', 'manual', PERSON_SENDS_MESSAGE) : null,
  // ---- Manual: we cannot fill this form, or the person or the site wants it done by hand.
  (i) =>
    MANUAL_ONLY_ATS.has(atsName(i))
      ? reason('ats_manual_only', 'manual', `Manual: ${atsName(i)} applications are done by hand.`)
      : null,
  (i) =>
    !MANUAL_ONLY_ATS.has(atsName(i)) && (i.ats.kind === null || !i.ats.adapterReady)
      ? reason('ats_unsupported', 'manual', 'Manual: we cannot fill this application form yet.')
      : null,
  (i) =>
    i.assessmentRequired
      ? reason('assessment_required', 'manual', 'Manual: this application includes an assessment.')
      : null,
  (i) =>
    !i.form.known && i.stage !== 'match'
      ? reason('form_unknown', 'manual', 'Manual: we could not read this application form.')
      : null,
  (i) =>
    i.terms === 'manual'
      ? reason(
          'terms_bar_automation',
          'manual',
          'Manual: this site’s terms do not allow automated applications.',
          'terms',
        )
      : null,
  // T-969 part 4: a job in the app has no form to fill elsewhere, so by hand means their own Send there.
  (i) =>
    i.autonomy === 'manual' && !inApp(i)
      ? reason(
          'profile_manual',
          'manual',
          'Manual: this profile is set to apply by hand.',
          'user_choice',
        )
      : null,
  (i) =>
    refused(i, 'provenance_not_passed')
      ? reason(
          'draft_not_checked',
          'manual',
          'Manual: the draft has not passed its checks, so it is written again before anything is sent.',
        )
      : null,
  // ---- Skip: never sent and never shown as a click.
  (i) =>
    i.duplicateApplied || refused(i, 'duplicate')
      ? reason(
          'duplicate_applied',
          'skip',
          'Skipped: you already applied to this role in another posting.',
        )
      : null,
  (i) =>
    i.scam || refused(i, 'scam_flag')
      ? reason('scam_flag', 'skip', 'Skipped: this posting looks unsafe.')
      : null,
  (i) =>
    i.companyExcluded || refused(i, 'company_excluded')
      ? reason('company_excluded', 'skip', 'Skipped: you asked us never to apply to this company.')
      : null,
  (i) =>
    !i.jobOpen
      ? reason('job_closed', 'skip', 'Skipped: the job closed before it could be sent.')
      : null,
  (i) => {
    if (!placerDecides(i)) return null;
    const score = i.fit.score;
    if (score !== null && score < i.fit.minimum)
      return reason(
        'weak_match',
        'skip',
        `Skipped: fit ${round(score)} is below your minimum of ${round(i.fit.minimum)}.`,
      );
    return refused(i, 'below_min_fit')
      ? reason('weak_match', 'skip', 'Skipped: the fit is below the minimum you set.')
      : null;
  },
  // ---- Wait: placed again later.
  (i) =>
    placerDecides(i) && i.fit.score === null
      ? reason('fit_pending', 'wait', 'Waiting: this job has no fit score yet.')
      : null,
  (i) =>
    i.dailyRemaining <= 0 || refused(i, 'daily_limit_reached')
      ? reason(
          'daily_limit',
          'wait',
          'Waiting: today’s limit is reached. It goes out tomorrow if the job is still open.',
        )
      : null,
  // ---- Ask once: the answer is saved and the application goes on.
  (i) =>
    i.knockoutUnknowns > 0
      ? reason(
          'knockout',
          'ask',
          `We need your answer to ${plural(i.knockoutUnknowns, 'eligibility question', 'eligibility questions')} once.`,
        )
      : null,
  (i) => {
    const low =
      i.form.minRequiredConfidence !== null && i.form.minRequiredConfidence < AUTO_MIN_CONFIDENCE;
    if (i.form.untrustedRequiredFields === 0 && !low) return null;
    const n = Math.max(i.form.untrustedRequiredFields, 1);
    return reason(
      'confirm_mapping',
      'ask',
      `Check what ${plural(n, 'question', 'questions')} on this form ${n === 1 ? 'is' : 'are'} asking. We remember it.`,
    );
  },
  (i) =>
    i.form.unknownRequiredFields > 0
      ? reason(
          'new_question',
          'ask',
          `Answer ${plural(i.form.unknownRequiredFields, 'new question', 'new questions')} once. We reuse the answer next time.`,
        )
      : null,
  (i) => {
    const open = [...new Set(i.riskyIntents.filter((r) => !r.confirmed).map((r) => r.intent))];
    if (open.length === 0 && !refused(i, 'unconfirmed_risky_answer')) return null;
    open.sort();
    const what = open.length > 0 ? open.join(', ') : 'a sensitive question';
    return reason('risky_answer', 'ask', `Confirm your answer to ${what}. We never guess these.`);
  },
  // ---- Click: only for a closed set of reasons, each with a category.
  (i) =>
    i.terms === 'one_click'
      ? reason(
          'terms_need_person',
          'click',
          'One click: this site’s terms need you to send it yourself.',
          'terms',
        )
      : null,
  (i) =>
    i.interactiveCheckDaysAgo !== null && i.interactiveCheckDaysAgo < CHALLENGE_COOLDOWN_DAYS
      ? reason(
          'interactive_check',
          'click',
          `One click: this site showed a check that needs a person ${plural(i.interactiveCheckDaysAgo, 'day', 'days')} ago.`,
          'check',
        )
      : null,
  (i) =>
    i.accountRequired
      ? reason(
          'account_required',
          'click',
          'One click: this site needs you to sign in or create an account.',
          'account',
        )
      : null,
  (i) =>
    i.certification || refused(i, 'certification_question')
      ? reason(
          'certification_question',
          'click',
          'One click: the form asks you to certify this application.',
          'certification',
        )
      : null,
  // T-998: the current employer. Nothing goes out by itself until the person has answered, and never
  // to the employer they chose to leave alone. The messages carry no name (the name is never_llm).
  (i) =>
    refused(i, 'employer_unanswered')
      ? reason(
          'employer_unanswered',
          'click',
          'One click: we need to know who you work for now before anything is sent for you. Answer that first.',
          'user_choice',
        )
      : null,
  (i) =>
    refused(i, 'employer_never')
      ? reason(
          'employer_never',
          'click',
          'One click: this is your current employer, and you chose never to apply there automatically.',
          'user_choice',
        )
      : null,
  (i) =>
    refused(i, 'employer_uncertain')
      ? reason(
          'employer_uncertain',
          'click',
          'One click: this company may be your current employer. Confirm before anything is sent for you.',
          'user_choice',
        )
      : null,
  // T-894 D5: a board somebody added and nobody confirmed. Never automatic; the person may send.
  (i) =>
    !i.companyConfirmed
      ? reason(
          'company_unconfirmed',
          'click',
          'One click: you added this page and we have not confirmed it belongs to this company.',
          'user_choice',
        )
      : null,
  // T-969 D11: the candidate can still apply to a company they hide from, but only by choosing to.
  (i) =>
    refused(i, 'company_blocked')
      ? reason(
          'company_blocked',
          'click',
          'One click: you hide your profile from this company. Send this one yourself if you want to.',
          'user_choice',
        )
      : null,
  // T-969 condition 2: an organisation in its first 30 days after verification gets one-click sends.
  (i) =>
    refused(i, 'org_new')
      ? reason(
          'org_new',
          'click',
          'One click: this employer joined recently, so you send to it yourself for now.',
          'user_choice',
        )
      : null,
  (i) =>
    i.autonomy === 'manual' && inApp(i)
      ? reason(
          'review_chosen',
          'click',
          'One click: this profile is set to apply by hand, so you send this one yourself.',
          'user_choice',
        )
      : null,
  (i) =>
    i.autonomy === 'one_tap' || refused(i, 'no_approval', 'withdrawn')
      ? reason(
          'review_chosen',
          'click',
          'One click: you chose to review applications before they are sent.',
          'user_choice',
        )
      : null,
  // Any refusal no earlier rule placed, including one added to COVER_REFUSALS later, is a click:
  // an uncovered application is never sent automatically.
  (i) =>
    !i.cover.covered && !placedElsewhere(i, i.cover.reason)
      ? reason(
          'not_in_approval',
          'click',
          'One click: this is outside what you approved for automatic sending.',
          'user_choice',
        )
      : null,
  (i) =>
    !i.autoAvailable || !i.systemOpen || !sendsAutomatically(atsName(i))
      ? reason(
          'system_not_open',
          'click',
          `One click: automatic sending is not open on ${i.ats.kind ?? 'this site'} yet.`,
          'rollout',
        )
      : null,
];

function failClosed(): Placement {
  return {
    outcome: 'manual',
    lane: 'manual',
    reasons: [
      reason(
        'policy_input_invalid',
        'manual',
        'Manual: we could not check this application safely.',
      ),
    ],
    provisional: false,
    policyVersion: LANE_POLICY_V2_VERSION,
  };
}

/** Places one application. Never throws: anything unexpected is Manual. */
export function placeApplication(input: unknown): Placement {
  try {
    const i = LanePolicyInputV2Schema.parse(input);
    const reasons = RULES.map((rule) => rule(i)).filter((r): r is PlacementReason => r !== null);
    const outcome = CLASS_ORDER.find((c) => reasons.some((r) => r.outcome === c)) ?? 'send';
    const lane: Lane = reasons.some((r) => r.outcome === 'manual')
      ? 'manual'
      : reasons.some((r) => r.outcome === 'click')
        ? 'one_tap'
        : 'auto';
    return {
      outcome,
      lane,
      reasons,
      provisional: i.stage === 'match',
      policyVersion: LANE_POLICY_V2_VERSION,
    };
  } catch {
    return failClosed();
  }
}
