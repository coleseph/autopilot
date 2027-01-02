import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract } from '../route';

/**
 * The Auto runner's attempt API (T-409 sections 6 and 7). Internal: reached only from the runner
 * container over the private network, and authenticated by the attempt's one-time token alone
 * (`Authorization: Attempt <token>`), never by a session. Each call is accepted once per state.
 */
export const AUTO_RESULT_OUTCOMES = [
  'submitted',
  'refused',
  'challenge',
  'aborted',
  'failed',
] as const;
/** Why the server refused to hand out or run an attempt (stored on the attempt, never a value). */
export const AUTO_REFUSAL_REASONS = [
  // The Auto preflight (ats-core AUTO_BLOCKS), all of them at once.
  'needs_you_items',
  'untrusted_required',
  's3_not_exact',
  'composed_needs_review',
  'file_missing',
  'unsupported_field',
  'schema_unverified',
  // The rest of the bundle checks.
  'auto_off',
  'kill_switch',
  'not_ready',
  'host_changed',
  'form_unavailable',
  'file_unavailable',
  'unavailable',
  // The runner reported a submit it never passed the click gate for (set by the server only).
  'submit_without_intent',
] as const;
export type AutoRefusalReason = (typeof AUTO_REFUSAL_REASONS)[number];

export const AUTO_CHALLENGE_KINDS = ['captcha', 'email_code', 'login_wall', 'other'] as const;

export const AutoBundleFile = z.object({
  ref: z.string().max(80),
  name: z.string().max(200),
  mimeType: z.string().max(100),
  /** Base64 of the file bytes; at most 10 MB decoded. */
  contentBase64: z.string(),
});

export const AutoBundle = z.object({
  attemptId: Id,
  applicationId: Id,
  ats: z.enum(['greenhouse', 'lever', 'ashby']),
  applyUrl: z.url().max(2000),
  targetHost: z.string().max(253),
  /** Carried into the runner's logs and the SubmitGate decision. */
  traceId: z.string().max(64),
  /** The FillPlan wire form (ats-core `FillPlanSchema`), validated before it leaves. */
  plan: z.record(z.string(), z.unknown()),
  /**
   * T-1014: the person's plain address for the fields that carry another one, used once when the form
   * refuses that one before Submit. Beside the plan, because an older client refuses a plan with more in it.
   */
  fallbacks: z
    .array(z.object({ signature: z.string().max(200), value: z.string().max(320) }))
    .max(10)
    .optional(),
  files: z.array(AutoBundleFile).max(10),
  /**
   * T-1022: the early answer of the hiring system's T-959 switch for this person and the route
   * `runner`. Only exactly `true` lets the run go on past an invisible check and fill. It decides
   * nothing about the click: the server reads the switch again when the click is asked for.
   */
  passiveChecks: z.boolean(),
});
export type AutoBundle = z.infer<typeof AutoBundle>;

export const autoAttemptBundle = defineContract({
  id: 'auto_attempt.bundle',
  method: 'POST',
  path: '/v1/internal/auto-attempt/bundle',
  response: AutoBundle,
  auth: { kind: 'public' },
  rateLimit: 'none',
  externalIo: true,
});

export const AUTO_INTENT_REFUSALS = [
  'kill_switch',
  'lane_not_auto',
  /** T-955: no send approval covers this send (none, withdrawn, outdated text, or outside its scope). */
  'approval_not_covered',
  'not_ready',
  'unavailable',
  /** T-1022: the page has an invisible check and the system's switch is closed at the click. */
  'passive_check_closed',
] as const;

/**
 * T-1022: the kind of bot check the runner sees on the page when it asks for the click. A page
 * with a visible check, or one it cannot classify, never gets this far: the run has stopped.
 */
export const AUTO_CHECK_CLASSES = ['none', 'passive'] as const;
export type AutoCheckClass = (typeof AUTO_CHECK_CLASSES)[number];
export const AutoSubmitIntentBody = strict({ checkClass: z.enum(AUTO_CHECK_CLASSES) });

export const autoAttemptSubmitIntent = defineContract({
  id: 'auto_attempt.submit_intent',
  method: 'POST',
  path: '/v1/internal/auto-attempt/submit-intent',
  body: AutoSubmitIntentBody,
  response: z.discriminatedUnion('allowed', [
    z.object({ allowed: z.literal(true), policyVersion: z.string().max(40) }),
    z.object({ allowed: z.literal(false), reason: z.enum(AUTO_INTENT_REFUSALS) }),
  ]),
  auth: { kind: 'public' },
  rateLimit: 'none',
  externalIo: true,
});

/** Closed shape: counts and enums only, never a field value (S1). */
export const AutoAttemptResultBody = strict({
  outcome: z.enum(AUTO_RESULT_OUTCOMES),
  challenge: z.enum(AUTO_CHALLENGE_KINDS).nullable(),
  /** Page URL host at the end, to catch a redirect off the target. */
  endHost: z.string().max(253).nullable(),
  filled: z.int().min(0).max(1000),
  needsYou: z.int().min(0).max(1000),
  issues: z.int().min(0).max(1000),
  /** T-1014: the form refused the first address, and the fallback of the bundle was filled in. */
  plainAddressUsed: z.literal(true).optional(),
  /** Set by the server when it refused the attempt; the runner sends none. */
  reasons: z.array(z.enum(AUTO_REFUSAL_REASONS)).max(20).optional(),
});
export type AutoAttemptResultBody = z.infer<typeof AutoAttemptResultBody>;

export const autoAttemptResult = defineContract({
  id: 'auto_attempt.result',
  method: 'POST',
  path: '/v1/internal/auto-attempt/result',
  body: AutoAttemptResultBody,
  response: z.object({ ok: z.literal(true) }),
  auth: { kind: 'public' },
  rateLimit: 'none',
  bodyLimitBytes: 4 * 1024,
  externalIo: true,
});

/** The runner’s three steps, under their names in the route table. */
export const autoAttemptRoutes = {
  'auto_attempt.bundle': autoAttemptBundle,
  'auto_attempt.submit_intent': autoAttemptSubmitIntent,
  'auto_attempt.result': autoAttemptResult,
} as const;
