/**
 * Application lifecycle contracts (T-107, doc 04 section 4): states, events,
 * actors, outbox topics and workflow inputs. Every payload here is ids and
 * enums only (T-005 S1, TM-DB-06): no field can carry free text, so the
 * outbox and the DBOS system tables never hold S2/S3 values.
 */
import { z } from 'zod';
import { DeviceBrowserSchema, DeviceOsSchema } from './devices.js';
import { SendSystemSchema } from './sources.js';

export * from './devices.js';

export const APPLICATION_STATES = [
  'discovered',
  'matched',
  'skipped',
  'queued',
  'drafting',
  'drafted',
  'awaiting_review',
  /** T-708: the user approved the One-tap draft and answers; only now may the extension fill. */
  'approved',
  'auto_ready',
  'manual_prep',
  'needs_you',
  'submitting',
  'submitted',
  'failed_retryable',
  'failed_final',
  'acknowledged',
  'assessment',
  'interview_requested',
  'interviewing',
  'rejected',
  'offer',
  'ghosted',
  'withdrawn',
] as const;
export type ApplicationState = (typeof APPLICATION_STATES)[number];
export const ApplicationStateSchema = z.enum(APPLICATION_STATES);

export const LANES = ['auto', 'one_tap', 'manual'] as const;
export type Lane = (typeof LANES)[number];
export const LaneSchema = z.enum(LANES);

export const APPLICATION_EVENTS = [
  'match',
  'skip',
  'queue',
  'start_draft',
  'draft_ready',
  'route_to_lane',
  /** T-708: the user approves the reviewed draft (One-tap). User actor only. */
  'approve',
  /** T-708: the draft or answers changed after approval: back to review for a new approval. */
  'revise',
  'start_submit',
  'submit_succeeded',
  'submit_failed_retryable',
  'submit_failed_final',
  'retry_submit',
  'give_up',
  'mark_submitted_manually',
  /** The user says an extension-observed submit did not happen (T-408, TM-EXT-06). */
  'undo_observed_submit',
  /** The user undoes a move an employer email made (docs/design/T-728-email-outcomes.md E7). */
  'undo_email_outcome',
  'raise_needs_you',
  /** The Auto runner could not or may not run this one: back to the user's review as One-tap (T-409 section 3). */
  'demote_lane',
  /** The Auto runner clicked submit and then met a challenge (T-409 section 12): hand to the user. */
  'submit_interrupted',
  'resolve_needs_you',
  /**
   * T-956: today's sending limit is reached, so an Auto application waits for a later day. The
   * state stays as it is (`drafted` or `auto_ready`); `applications.send_after` moves to the next
   * UTC midnight and never earlier. System actors only, reason `daily_limit`.
   */
  'defer_send',
  /**
   * T-956 condition 3: the person takes back an application the system skipped (weak match,
   * excluded company, duplicate role, scam flag). It goes to their own review as One-tap, never back
   * into automatic placement. The database half allows it only when the latest event is that skip.
   */
  'undo_system_skip',
  'withdraw',
  'acknowledge',
  'assessment_received',
  'interview_requested',
  'interview_scheduled',
  'rejected',
  'offer_received',
  'ghost_timeout',
] as const;
export type ApplicationEvent = (typeof APPLICATION_EVENTS)[number];
export const ApplicationEventSchema = z.enum(APPLICATION_EVENTS);

/** Initial states a new applications row may be inserted with (DB trigger enforces the same list). */
export const INITIAL_STATES = [
  'discovered',
  'matched',
  'queued',
] as const satisfies readonly ApplicationState[];

const UUID = z.uuid();
/** Coarse browser and OS of a sign-in, from the user agent (T-510 CO-21). Never the raw string. */
const NAME = z.string().regex(/^[a-z][a-z0-9_]{0,40}$/);

/**
 * Who caused a transition (written to application_events.actor):
 * `user:<uuid>`, `system`, `worker:<name>` or `agent:<name>`.
 */
export const ActorSchema = z.union([
  z.templateLiteral(['user:', UUID]),
  z.literal('system'),
  z.templateLiteral(['worker:', NAME]),
  z.templateLiteral(['agent:', NAME]),
]);
export type Actor = z.infer<typeof ActorSchema>;

/** Reason codes for application_events.reason: a closed enum, never free text. */
export const TRANSITION_REASONS = [
  'user_action',
  'lane_policy',
  'captcha_or_login_wall',
  'unmapped_required_field',
  'missing_answer',
  'knockout_question',
  'ats_error',
  'network_error',
  'retries_exhausted',
  'email_signal',
  'no_response_timeout',
  'job_closed',
  /** The extension saw the user submit (T-408): a page could fake it, so the user can undo it. */
  'extension_observed',
  /** The Auto runner may have clicked submit but never reported back (T-409 section 11). */
  'outcome_unknown',
  /** The Auto runner clicked submit and then met a challenge: it may already have been submitted. */
  'submit_interrupted',
  /** T-708: why the user skipped an application from review (a closed set, never free text). */
  'skip_not_a_fit',
  'skip_location',
  'skip_compensation',
  'skip_company',
  'skip_already_applied',
  'skip_other',
  /** T-708: the draft or the answers changed after the user approved. */
  'draft_edited',
  'answers_changed',
  /** T-704: the draft workflow could not write a validated draft; the needs-you item names why. */
  'draft_failed',
  /** T-955 D9: the person withdrew their send approval, so a queued send went back to review. */
  'send_approval_withdrawn',
  /** T-956: why the system skipped a drafted or Auto application (with `job_closed`). */
  'weak_match',
  'company_excluded',
  'duplicate_applied',
  'scam_flag',
  /** T-956: today's sending limit is reached (`defer_send`). */
  'daily_limit',
  /**
   * T-956 part 4: the draft step found questions only the person can answer. They are asked once
   * (needs-you field items); when the last one closes the application is placed again.
   */
  'answers_needed',
  /**
   * T-959 AC 3: the health monitor closed automatic sending on this hiring system, so a queued send
   * went back to one click. Placement counts it under the T-956 `rollout` category, not a legal one.
   */
  'send_route_closed',
] as const;
/** Reasons a user may give when skipping from review (T-708). */
export const SKIP_REASONS = [
  'skip_not_a_fit',
  'skip_location',
  'skip_compensation',
  'skip_company',
  'skip_already_applied',
  'skip_other',
] as const satisfies readonly (typeof TRANSITION_REASONS)[number][];
export type SkipReason = (typeof SKIP_REASONS)[number];
/**
 * T-956: the only reasons the system may skip a drafted or Auto application for (design section 6).
 * A user skip keeps the T-708 reasons; these never come from a user.
 */
export const SYSTEM_SKIP_REASONS = [
  'weak_match',
  'company_excluded',
  'duplicate_applied',
  'scam_flag',
  'job_closed',
] as const satisfies readonly (typeof TRANSITION_REASONS)[number][];
export type SystemSkipReason = (typeof SYSTEM_SKIP_REASONS)[number];
/** System skips a person may take back with `undo_system_skip`: a closed job has nothing to apply to. */
export const UNDOABLE_SYSTEM_SKIP_REASONS = SYSTEM_SKIP_REASONS.filter(
  (r): r is Exclude<SystemSkipReason, 'job_closed'> => r !== 'job_closed',
);
export const SkipReasonSchema = z.enum(SKIP_REASONS);
export type TransitionReason = (typeof TRANSITION_REASONS)[number];
export const TransitionReasonSchema = z.enum(TRANSITION_REASONS);

/**
 * Why a draft needs the user (T-704, T-810): the needs-you item an application in needs_you
 * (`draft_failed`) carries. A closed set, so the web has words for each and no free text is stored.
 * `delivery_failed`: the draft never started because its outbox delivery went dead; the user's
 * "done" starts a new draft. `form_being_read` (T-821): the job's application form was still being
 * read a day after the application was queued. `preparation_failed` (T-956 part 6): the draft was
 * written but the application could not be prepared and placed, after every automatic try.
 */
export const DRAFT_ITEM_REASONS = [
  'application_not_found',
  'no_job',
  'job_not_found',
  'no_citable_facts',
  'model_refused',
  'over_budget',
  'model_failed',
  'delivery_failed',
  'ai_consent_required',
  'form_being_read',
  'preparation_failed',
] as const;
export type DraftItemReason = (typeof DRAFT_ITEM_REASONS)[number];

/** Trace carrier (T-105 design section 3.3): W3C headers only. */
export const TraceCarrierPayloadSchema = z
  .object({
    traceparent: z.string().regex(/^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/),
    tracestate: z
      .string()
      .max(512)
      .regex(/^[\x20-\x7e]*$/)
      .optional(),
  })
  .strict();

/** Outbox topics and their payload schemas. Payloads: ids and enums only. */
/** A provider's unsigned 64-bit id as decimal digits (Gmail history ids); integer-like, not text. */
export const DecimalIdSchema = z.string().regex(/^[0-9]{1,20}$/);
/** A Stripe event id (`evt_` plus alphanumerics): an opaque provider id, never text. */
export const StripeEventIdSchema = z.string().regex(/^evt_[A-Za-z0-9]{1,250}$/);

/** T-601 interview stages (mirrors packages/core coach STAGES; a core test keeps them equal). */
export const PREP_STAGES = [
  'recruiter_screen',
  'hiring_manager',
  'technical',
  'onsite',
  'unknown',
] as const;
export const PrepStageSchema = z.enum(PREP_STAGES);
export type PrepStage = z.infer<typeof PrepStageSchema>;

/** The hiring stages an employer can give an application it received in the app (T-969 section 6). */
export const EMPLOYER_STAGES = ['reviewing', 'interview', 'offer', 'rejected'] as const;
export const EmployerStageSchema = z.enum(EMPLOYER_STAGES);
export type EmployerStage = z.infer<typeof EmployerStageSchema>;

export const OUTBOX_PAYLOADS = {
  'workflow.draft': z
    .object({ applicationId: UUID, userId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  'workflow.submit': z
    .object({
      applicationId: UUID,
      userId: UUID,
      lane: LaneSchema,
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /**
   * T-969: send an automatic application to an employer inside the app. Written in place of
   * `workflow.submit` for a job an employer wrote here; the privacy service claims it.
   */
  'workflow.deliver_in_app': z
    .object({ applicationId: UUID, userId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  /**
   * T-408 part 3a-2: prepare the form answers of an application that entered review
   * (`awaiting_review`) or manual prep (`manual_prep`). Ids only; the worker loads the rest.
   */
  'workflow.prepare_answers': z
    .object({
      applicationId: UUID,
      userId: UUID,
      /** T-956 part 6: `unprepared` is the last recovery try. Nothing is prepared; a drafted application goes to review. */
      mode: z.enum(['unprepared']).optional(),
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /**
   * T-604 part 9b: run an agent the user started (TM-INB-04: only from the user's own request,
   * checked at the API with the web session). `requestedAtMs` lets the worker refuse a stale run.
   * The session id stays out: payloads carry ids and enums only.
   */
  'workflow.agent_run': z
    .object({
      userId: UUID,
      agentType: z.enum(['outreach']),
      requestedAtMs: z.int().min(0),
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  'workflow.ghost_timer': z
    .object({
      applicationId: UUID,
      userId: UUID,
      days: z.int().min(1).max(365),
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /**
   * T-716: scan one uploaded file off the request path. Ids only; the worker reads the pinned
   * object version from the row, so a re-delivered row never scans a different object.
   */
  'files.scan': z
    .object({ fileId: UUID, userId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  /** T-602: score one practice answer (text, or voice once the speech adapter lands); ids only. */
  'workflow.practice': z
    .object({ sessionId: UUID, userId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  /** T-203: one resume import; the workflow loads everything else under the owner's RLS scope. */
  'workflow.resume_import': z
    .object({ importId: UUID, userId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  /**
   * T-203 (ADR-0026 amendment): drop an import's staged text once `purgeAfterMs` (epoch ms) has
   * passed, unless the user's DEK already holds it. Written in the transaction that stages it.
   */
  'workflow.resume_import_purge': z
    .object({
      importId: UUID,
      userId: UUID,
      purgeAfterMs: z.int().positive(),
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /** T-741: read one experience note (round 1 or 2); the workflow loads the words under the owner's RLS scope. */
  'workflow.experience_note_read': z
    .object({
      noteId: UUID,
      userId: UUID,
      round: z.int().min(1).max(2),
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /** T-741 D10: delete an unconfirmed note once `purgeAfterMs` (epoch ms) has passed. Written in the transaction that inserts it. */
  'workflow.experience_note_purge': z
    .object({
      noteId: UUID,
      userId: UUID,
      purgeAfterMs: z.int().positive(),
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /**
   * T-410: the user cleared the last needs-you item of an application whose durable workflow is
   * waiting (`waitForUser`). `itemId` is the application item that names the waiting workflow;
   * the worker reads the workflow id from it and forwards the resolution.
   */
  'workflow.needs_you_resolved': z
    .object({
      applicationId: UUID,
      userId: UUID,
      itemId: UUID,
      resolution: z.enum(['resolved', 'withdraw']),
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /** T-210: build one data export archive; the workflow loads everything under the owner's scope. */
  'workflow.export': z
    .object({ exportId: UUID, userId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  /**
   * T-210: delete one decrypted download copy once its link has expired. The worker rebuilds the
   * object key from these ids, so a payload can never name another object.
   */
  'workflow.export_download_cleanup': z
    .object({
      exportId: UUID,
      userId: UUID,
      /** Random UUID naming the staged copy (not a row id). */
      nonce: UUID,
      /** Epoch milliseconds after which the copy is deleted. */
      deleteAfterMs: z.int().positive(),
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  'workflow.match_profile': z
    .object({ userId: UUID, profileId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  /**
   * T-601: build (or rebuild) the interview prep pack of an application. Written when an interview
   * item with an application is created, and when the user asks to regenerate. Ids and the stage
   * enum only; the worker loads the posting and facts under the owner's RLS scope.
   */
  'workflow.prep_pack': z
    .object({
      userId: UUID,
      applicationId: UUID,
      interviewItemId: UUID,
      stage: PrepStageSchema,
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /**
   * T-846: draft an introduction answer for a request the person made. The request row holds what
   * they typed until the worker finishes; this row carries ids only.
   */
  'workflow.intro_answer': z
    .object({ userId: UUID, requestId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  /**
   * T-708: the user approved a One-tap application. Consumed by T-732 (phone handoff reminder);
   * ids and the trace carrier only.
   */
  'application.approved': z
    .object({ applicationId: UUID, userId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  'notify.needs_you': z
    .object({
      applicationId: UUID,
      userId: UUID,
      reason: TransitionReasonSchema,
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /** T-210: the user's data export is ready. Ids only; the email carries no download link (AB-15). */
  'notify.export_ready': z
    .object({ exportId: UUID, userId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  /**
   * T-508: a subscription was cancelled and refunded because its card already pays for another
   * account (S1, AB-06). Ids only; the email names no card and no other account.
   */
  /**
   * T-732 §6: the user has applications ready to submit on their computer. The user id only: the
   * worker counts them when it delivers, and the message carries the count, never a job or answer.
   * One per user per UTC day (idempotency key `ready_on_computer:<user>:<day>`).
   */
  'notify.ready_on_computer': z
    .object({ userId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  /**
   * T-510 CO-21: a sign-in from a browser this account has not used before
   * (docs/design/T-510-new-device.md D4). Enums and ints only: no IP, user agent, session id or
   * location. `others` counts earlier new devices whose notice the hourly cap held back.
   */
  'notify.new_sign_in': z
    .object({
      userId: UUID,
      browser: DeviceBrowserSchema,
      os: DeviceOsSchema,
      signedInAtMs: z.int().nonnegative(),
      others: z.int().min(0).max(1000),
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /**
   * T-510 CO-21 D6: queued, delayed, when the hourly cap holds a notice back. At delivery the worker
   * counts and marks the held devices, and sends nothing if a later notice already reported them.
   */
  'notify.new_sign_in_summary': z
    .object({ userId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  /**
   * T-901 part 3: a phone was paired to the account (docs/design/T-901.md section 2.2). Queued in
   * the pairing's own transaction, for every pairing. No device label, install id, key or IP.
   */
  'notify.new_phone': z
    .object({
      userId: UUID,
      pairedAtMs: z.int().nonnegative(),
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  'notify.billing_blocked': z
    .object({ userId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  'notify.status_change': z
    .object({
      applicationId: UUID,
      userId: UUID,
      toState: ApplicationStateSchema,
      /** T-728: the move came from this employer email; the notice offers its undo. */
      emailEventId: UUID.optional(),
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /**
   * T-955 D9: the person withdrew their send approval. The worker moves every `auto_ready` application of
   * this user back to review with `demote_lane` through `transition()`. Ids only.
   */
  'send_approval.withdrawn': z
    .object({ userId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  /**
   * T-959 D9: automatic sending on this hiring system was closed. Queued by the close definer, one
   * row per user with a queued automatic send there. The worker moves those applications to one
   * click through `transition()` and queues the notice. Ids and enums only.
   */
  'send_route.closed': z
    .object({ userId: UUID, ats: SendSystemSchema, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  /** T-959 D9: the notice for `send_route.closed`. A count only, never a job or company. */
  'notify.send_route_paused': z
    .object({
      userId: UUID,
      ats: SendSystemSchema,
      count: z.int().min(1).max(10_000),
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /**
   * T-969 AC 7: an organisation lost its verification while this user has open applications there.
   * Queued by the database trigger that follows the status change, one row per user and lapse. An id
   * and a count, never the organisation.
   */
  'notify.employer_unverified': z
    .object({
      userId: UUID,
      applicationId: UUID,
      count: z.int().min(1).max(10_000),
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /**
   * T-969 part 3d: an employer gave an application it received in the app a hiring stage. Queued by
   * `employer_set_stage` with the copy id and the stage only; the worker finds the application in the
   * row owner's own receipts and moves it through `transition()`.
   */
  'employer_stage.changed': z
    .object({
      copyId: UUID,
      stage: EmployerStageSchema,
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /** A Gmail push or poll found new history for one connected mailbox (T-504). Ids only. */
  'gmail.sync': z
    .object({
      userId: UUID,
      historyId: DecimalIdSchema,
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
  /**
   * The user disconnected Gmail (T-504 AC 3). Only the inbox worker can decrypt the refresh token
   * (TM-INB-01), so the API marks the connection and the worker revokes it and purges.
   */
  'gmail.disconnect': z
    .object({ userId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  /** The user asked to undo one triage action (T-504); the worker restores the labels. */
  'gmail.undo': z
    .object({ userId: UUID, emailEventId: UUID, trace: TraceCarrierPayloadSchema.optional() })
    .strict(),
  /**
   * T-508: a verified Stripe event for this user's customer. The worker re-fetches the customer's
   * state from Stripe; the event only says "look again". One message per event id, so every later
   * event syncs again (the key never collapses events across time).
   */
  'billing.sync': z
    .object({
      userId: UUID,
      stripeEventId: StripeEventIdSchema,
      trace: TraceCarrierPayloadSchema.optional(),
    })
    .strict(),
} as const;
export type OutboxTopic = keyof typeof OUTBOX_PAYLOADS;
export const OUTBOX_TOPICS = Object.keys(OUTBOX_PAYLOADS) as OutboxTopic[];
export type OutboxPayload<T extends OutboxTopic> = z.infer<(typeof OUTBOX_PAYLOADS)[T]>;
/** What a caller supplies: the topic's ids and enums. `enqueueOutbox` adds the trace carrier itself (T-805). */
export type OutboxPayloadInput<T extends OutboxTopic> = Omit<OutboxPayload<T>, 'trace'>;

/**
 * The schemas `enqueueOutbox` writes with (T-805 section 4): the read schemas above, plus a trace
 * carrier that must be present. Reads keep `trace` optional for the 7-day outbox retention window,
 * because rows written before this change have none; a contract PR after one release plus 7 days
 * folds the two together (tracked in the security register).
 */
export const OUTBOX_PAYLOADS_WRITE = Object.fromEntries(
  OUTBOX_TOPICS.map((topic) => {
    const read: z.ZodType<Record<string, unknown>> = OUTBOX_PAYLOADS[topic];
    return [
      topic,
      read.refine((p) => p['trace'] !== undefined, {
        error: 'trace is required',
        path: ['trace'],
      }),
    ];
  }),
) as { [T in OutboxTopic]: z.ZodType<OutboxPayload<T>> };

/** Days without any signal before a submitted application becomes `ghosted`. */
export const GHOST_AFTER_DAYS = 30;
