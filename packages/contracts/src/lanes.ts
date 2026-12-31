/**
 * Lane policy input (T-310, doc 04 section 5, ADR-0003). Every value the policy reads, gathered
 * by the caller from the database and validated here. Anything that fails this schema makes the
 * policy fail closed to Manual (T-310 S1, ASVS V16.5.3).
 */
import { z } from 'zod';
import { LaneSchema } from './applications';

const Count = z.int().min(0).max(10_000);
const Unit = z.number().min(0).max(1);

/**
 * When the policy runs: when a match is scored (the form may not be read yet, so the lane is
 * provisional), when the application is drafted, and inside SubmitGate at submit time.
 */
export const LANE_STAGES = ['match', 'draft', 'submit'] as const;
export type LaneStage = (typeof LANE_STAGES)[number];

export const LanePolicyInputSchema = z.strictObject({
  stage: z.enum(LANE_STAGES),
  ats: z.strictObject({
    /** ATS kind detected for the posting (lowercase), or null when unknown. */
    kind: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,39}$/)
      .nullable(),
    /** A fill adapter for this ATS is shipped and enabled. */
    adapterReady: z.boolean(),
  }),
  /** The ATS needs an account or sign-in before applying. */
  accountRequired: z.boolean(),
  /** The posting needs an assessment or test as part of applying. */
  assessmentRequired: z.boolean(),
  form: z.strictObject({
    /** The form schema was fetched or parsed. False when it could not be read. */
    known: z.boolean(),
    /** Required fields with no mapped intent. */
    unknownRequiredFields: Count,
    /**
     * Required fields whose mapping trust is neither `exact` nor `trusted` (ats-core
     * `mappingTrust`): a first-seen or unreviewed mapping, however confident (AB-16).
     */
    untrustedRequiredFields: Count,
    /** Lowest mapping confidence over required fields; null when there are none. */
    minRequiredConfidence: Unit.nullable(),
  }),
  /** Risky intents the form asks, and whether each has a stored, user-confirmed answer. */
  riskyIntents: z
    .array(
      z.strictObject({
        intent: z.string().regex(/^[a-z][a-z0-9_.]{0,79}$/),
        confirmed: z.boolean(),
      }),
    )
    .max(200),
  /** Knockout questions from T-309 the user has not answered (`FitResult.unknowns`). */
  knockoutUnknowns: Count,
  /** Days since a challenge (captcha, email code, login wall) on this board; null if never. */
  daysSinceChallenge: z.int().min(0).max(100_000).nullable(),
  /** The job's board belongs to the company it names (T-894 D5). False caps the job at one tap. */
  companyConfirmed: z.boolean(),
  /** The profile's autonomy setting. */
  autonomy: LaneSchema,
  /** Auto is switched on for this deployment (off for everyone until T-409 passes its gate). */
  autoAvailable: z.boolean(),
  /** The user opted in to Auto for this profile with step-up MFA, and has not revoked it. */
  autoConfirmed: z.boolean(),
  /** Auto submissions left today for this profile and user (the smaller of the two). */
  autoCapRemaining: Count,
  fit: z.strictObject({
    /** Calibrated fit 0..100; null when the job is not scored. */
    score: z.number().min(0).max(100).nullable(),
    /** The profile's fit threshold. */
    threshold: z.number().min(0).max(100),
  }),
});
export type LanePolicyInput = z.infer<typeof LanePolicyInputSchema>;

/**
 * Why the setup approval does not cover a send (T-955 `coversSend`), plus `approval_unreadable`
 * for a loader that failed. Lane policy v2 (T-956) maps each one to an outcome; it never decides
 * coverage itself. Shared here so the policy input can validate it.
 */
export const COVER_REFUSALS = [
  'no_approval',
  'withdrawn',
  'outdated_text',
  'profile_not_covered',
  'employer_unanswered',
  'employer_never',
  'employer_uncertain',
  'company_excluded',
  'company_blocked',
  'org_new',
  'below_min_fit',
  'daily_limit_reached',
  'answer_group_not_covered',
  'unconfirmed_risky_answer',
  'form_being_read',
  'certification_question',
  'provenance_not_passed',
  'scam_flag',
  'duplicate',
  'approval_unreadable',
] as const;
export type CoverRefusal = (typeof COVER_REFUSALS)[number];

/** The terms register's verdict for this system and employer (T-953), already resolved. */
export const TERMS_VERDICTS = ['auto_allowed', 'one_click', 'manual'] as const;
export type TermsVerdict = (typeof TERMS_VERDICTS)[number];

/** Who reserved the application: the automatic placer, the person, or nobody yet (a match). */
export const RESERVERS = ['placer', 'user'] as const;
export type Reserver = (typeof RESERVERS)[number];

/**
 * Lane policy v2 input (T-956, ADR-0033, docs/design/T-956.md section 8). Strict like v1: any
 * value that does not validate makes the policy fail closed to Manual.
 */
export const LanePolicyInputV2Schema = z.strictObject({
  stage: z.enum(LANE_STAGES),
  ats: z.strictObject({
    kind: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,39}$/)
      .nullable(),
    adapterReady: z.boolean(),
  }),
  accountRequired: z.boolean(),
  assessmentRequired: z.boolean(),
  form: z.strictObject({
    known: z.boolean(),
    unknownRequiredFields: Count,
    untrustedRequiredFields: Count,
    minRequiredConfidence: Unit.nullable(),
  }),
  riskyIntents: z
    .array(
      z.strictObject({
        intent: z.string().regex(/^[a-z][a-z0-9_.]{0,79}$/),
        confirmed: z.boolean(),
      }),
    )
    .max(200),
  knockoutUnknowns: Count,
  /** The profile's autonomy: `one_tap` means the person chose to review; `auto` means nothing now. */
  autonomy: LaneSchema,
  /** Automatic sending is switched on for this deployment. */
  autoAvailable: z.boolean(),
  /** The hiring system's T-959 switch lets this person send automatically. False until T-959. */
  systemOpen: z.boolean(),
  terms: z.enum(TERMS_VERDICTS),
  /** Days since the newest interactive check (T-954) on this board for this person; null if never. */
  interactiveCheckDaysAgo: z.int().min(0).max(100_000).nullable(),
  /** `coversSend` (T-955). At the match stage only its profile-level refusals can appear. */
  cover: z.discriminatedUnion('covered', [
    z.strictObject({ covered: z.literal(true) }),
    z.strictObject({ covered: z.literal(false), reason: z.enum(COVER_REFUSALS) }),
  ]),
  /** A required field asks the person to certify this application (T-955 D11). */
  certification: z.boolean(),
  /** Null for a match not reserved yet. A weak fit skips only what the placer reserved. */
  reservedBy: z.enum(RESERVERS).nullable(),
  /** Sends left today under the profile and plan caps (the approval's own limit is in `cover`). */
  dailyRemaining: Count,
  jobOpen: z.boolean(),
  /** The person already applied to this role through another posting (T-952). */
  duplicateApplied: z.boolean(),
  scam: z.boolean(),
  /** The person excluded the job's company (profile exclusions). */
  companyExcluded: z.boolean(),
  /** The job's board belongs to the company it names; false is never sent automatically (T-894 D5). */
  companyConfirmed: z.boolean(),
  fit: z.strictObject({
    score: z.number().min(0).max(100).nullable(),
    /** The higher of the profile's threshold and the approval's minimum fit. */
    minimum: z.number().min(0).max(100),
  }),
});
export type LanePolicyInputV2 = z.infer<typeof LanePolicyInputV2Schema>;
