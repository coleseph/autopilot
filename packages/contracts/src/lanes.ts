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
