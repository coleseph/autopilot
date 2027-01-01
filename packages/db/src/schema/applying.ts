/** Domain: applying (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  foreignKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, ciphertext, hmac, pk, timestamps } from './columns.js';
import { questionIntents } from './catalog.js';
import { jobs } from './discovery.js';
import { users } from './identity.js';
import { matches } from './matching.js';
import { profiles } from './profiles.js';
import { files } from './storage.js';

/** form_schemas (global, T-405). Retention: versioned. DOM-sourced schemas come from the user's browser; strip any prefilled values before upload (TM-EXT-05). */
export const formSchemas = pgTable(
  'form_schemas',
  {
    id: pk(),
    ats: text('ats').notNull(), // S0
    signature: text('signature').notNull(), // S0
    schema: jsonb('schema'), // S0 U
    source: text('source'), // S0
    version: integer('version'), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('form_schemas_ats_signature_version_key').on(t.ats, t.signature, t.version),
    check('form_schemas_source_ck', sql`${t.source} in ('api', 'dom')`),
  ],
);

/** field_mappings (global, T-405). Retention: versioned. Shared cache: a mapping is trusted at >= 0.95 only after review or k distinct confirmations (AB-16). */
export const fieldMappings = pgTable(
  'field_mappings',
  {
    id: pk(),
    signature: text('signature').notNull(), // S0
    intentId: uuid('intent_id').references(() => questionIntents.id), // S0
    valueRule: jsonb('value_rule').notNull(), // S0
    confidence: doublePrecision('confidence'), // S0
    method: text('method'), // S0
    evidenceCount: integer('evidence_count').default(0).notNull(), // S0
    reviewedAt: timestamp('reviewed_at', TZ), // S0
    ...timestamps(),
  },
  (t) => [index('field_mappings_signature_idx').on(t.signature)],
);

/** applications (user, T-107). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const applications = pgTable(
  'applications',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    profileId: uuid('profile_id').references(() => profiles.id, { onDelete: 'cascade' }), // S1
    jobId: uuid('job_id').references(() => jobs.id), // S0
    matchId: uuid('match_id').references(() => matches.id), // S1
    state: text('state').notNull().default('discovered'), // S1
    stateChangedAt: timestamp('state_changed_at', TZ), // S1
    lane: text('lane'), // S1
    ats: text('ats').notNull(), // S0
    externalApplicationId: text('external_application_id'), // S1
    submittedAt: timestamp('submitted_at', TZ), // S1
    idempotencyKey: text('idempotency_key'), // S1
    approvalInputs: hmac('approval_inputs'), // S1 H: SHA-256 of an approval's inputs (T-708)
    sendAfter: timestamp('send_after', TZ), // S1: set only by defer_send, never earlier (T-956)
    /** The lane policy's reason codes for where the application was last placed (T-956 D1). */
    placementReasons: text('placement_reasons').array(), // S1
    ...timestamps(),
  },
  (t) => [
    index('applications_match_id_idx').on(t.matchId),
    index('applications_profile_id_idx').on(t.profileId),

    index('applications_user_state_idx').on(t.userId, t.state),
    uniqueIndex('applications_user_idempotency_key').on(t.userId, t.idempotencyKey),
    index('applications_job_idx').on(t.jobId),
    check(
      'applications_state_ck',
      sql`${t.state} in ('discovered', 'matched', 'skipped', 'queued', 'drafting', 'drafted', 'awaiting_review', 'approved', 'auto_ready', 'manual_prep', 'needs_you', 'submitting', 'submitted', 'failed_retryable', 'failed_final', 'acknowledged', 'assessment', 'interview_requested', 'interviewing', 'rejected', 'offer', 'ghosted', 'withdrawn')`,
    ),
    check('applications_lane_ck', sql`${t.lane} in ('auto', 'one_tap', 'manual')`),
  ],
);

/** application_events (user, T-107). Retention: until the user deletes it or the account (crypto-shred, D-16). Append-only: UPDATE and DELETE rejected by trigger (T-101); removed only by account deletion. */
export const applicationEvents = pgTable(
  'application_events',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id')
      .references(() => applications.id)
      .notNull(), // S1
    fromState: text('from_state'), // S1
    toState: text('to_state').notNull(), // S1
    event: text('event').notNull(), // S1
    actor: text('actor').notNull(), // S1
    reason: text('reason'), // S1 F
    traceId: text('trace_id'), // S1
    /** T-708: the request's client key on approve, skip and revise; unique per application. */
    clientKey: uuid('client_key'), // S1
    /** T-955 D2: the send approval that covered this send; set only on start_submit for a covered send. */
    approvalId: uuid('approval_id'), // S1
    ...timestamps(),
  },
  (t) => [
    index('application_events_user_idx').on(t.userId),
    index('application_events_application_idx').on(t.applicationId, t.createdAt),
    uniqueIndex('application_events_client_key')
      .on(t.applicationId, t.clientKey)
      .where(sql`${t.clientKey} IS NOT NULL`),
    check(
      'application_events_to_state_ck',
      sql`${t.toState} in ('discovered', 'matched', 'skipped', 'queued', 'drafting', 'drafted', 'awaiting_review', 'approved', 'auto_ready', 'manual_prep', 'needs_you', 'submitting', 'submitted', 'failed_retryable', 'failed_final', 'acknowledged', 'assessment', 'interview_requested', 'interviewing', 'rejected', 'offer', 'ghosted', 'withdrawn')`,
    ),
    // T-805: a W3C trace id or NULL (added NOT VALID in 0091, so rows from before are not checked).
    check(
      'application_events_trace_id_w3c',
      sql`${t.traceId} IS NULL OR ${t.traceId} ~ '^[0-9a-f]{32}$'`,
    ),
  ],
);

/** artifacts (user, T-411). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const artifacts = pgTable(
  'artifacts',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id')
      .references(() => applications.id, { onDelete: 'cascade' })
      .notNull(), // S1
    kind: text('kind').notNull(), // S1
    fileId: uuid('file_id').references(() => files.id), // S2 P
    contentSha256: text('content_sha256').notNull(), // S1
    factIds: uuid('fact_ids').array(), // S1
    promptVersion: text('prompt_version'), // S1
    validatorReport: jsonb('validator_report'), // S1 F
    ...timestamps(),
  },
  (t) => [
    index('artifacts_file_id_idx').on(t.fileId),

    index('artifacts_user_idx').on(t.userId),
    index('artifacts_application_idx').on(t.applicationId),
    uniqueIndex('artifacts_application_kind_sha_key').on(t.applicationId, t.kind, t.contentSha256),
    check('artifacts_kind_ck', sql`${t.kind} in ('resume', 'cover_letter')`),
  ],
);

/** application_drafts (user, T-412). Retention: with the application; the user can delete it. The tailored resume and cover letter as the review screen shows them, written by the application workflow after the provenance validator passed. */
export const applicationDrafts = pgTable(
  'application_drafts',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }), // S1
    resume: jsonb('resume').notNull(), // S2 F
    coverLetter: jsonb('cover_letter'), // S2 F
    fieldLabels: jsonb('field_labels')
      .notNull()
      .default(sql`'{}'::jsonb`), // S1 UF
    promptVersion: text('prompt_version'), // S1
    /** T-708: an approval names this; every edit increments it, a new workflow run resets it. */
    version: integer('version').notNull().default(1), // S1
    editedAt: timestamp('edited_at', TZ), // S1
    /** T-708: the client key of the last edit, so a repeated edit request is a no-op. */
    lastClientKey: uuid('last_client_key'), // S1
    /** T-704: the fact ids the draft cites; the approval fingerprint covers these facts. */
    citedFactIds: uuid('cited_fact_ids').array(), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('application_drafts_application_key').on(t.applicationId),
    index('application_drafts_user_idx').on(t.userId),
    check('application_drafts_version_ck', sql`${t.version} >= 1`),
  ],
);

/** application_snapshots (user, T-411). Retention: until the user deletes it or the account (crypto-shred, D-16). Immutable: no UPDATE (trigger). */
export const applicationSnapshots = pgTable(
  'application_snapshots',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id')
      .references(() => applications.id)
      .notNull(), // S1
    resumeArtifactId: uuid('resume_artifact_id').references(() => artifacts.id), // S1
    coverArtifactId: uuid('cover_artifact_id').references(() => artifacts.id), // S1
    formSchemaId: uuid('form_schema_id'), // S0
    encAnswers: ciphertext('enc_answers').notNull(), // S3 EN
    answersDigest: text('answers_digest').notNull(), // S1
    submittedAt: timestamp('submitted_at', TZ), // S1
    /** 1 + the application's undone submits when this was taken (migration 0041). */
    attempt: integer('attempt').notNull().default(1), // S1
    ...timestamps(),
  },
  (t) => [
    index('application_snapshots_cover_artifact_id_idx').on(t.coverArtifactId),
    index('application_snapshots_resume_artifact_id_idx').on(t.resumeArtifactId),

    index('application_snapshots_user_idx').on(t.userId),
    uniqueIndex('application_snapshots_application_attempt_key').on(t.applicationId, t.attempt),
  ],
);

/** needs_you_items (user, T-410). Retention: resolved items kept 1 year. */
export const needsYouItems = pgTable(
  'needs_you_items',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id')
      .references(() => applications.id, { onDelete: 'cascade' })
      .notNull(), // S1
    kind: text('kind').notNull(), // S1
    reason: text('reason'), // S1 F
    questionText: text('question_text'), // S1 UF
    context: jsonb('context'), // S1 UF
    suggestedAnswer: text('suggested_answer'), // S2 F
    suggestedFactIds: uuid('suggested_fact_ids').array(), // S1
    resolution: text('resolution'), // S2 F
    resolvedAt: timestamp('resolved_at', TZ), // S1
    fieldSignature: text('field_signature'), // S0
    intentKey: text('intent_key'), // S0
    workflowId: text('workflow_id'), // S1
    resolutionKind: text('resolution_kind'), // S1
    ...timestamps(),
  },
  (t) => [
    index('needs_you_items_application_id_idx').on(t.applicationId),
    index('needs_you_items_user_id_idx').on(t.userId),

    index('needs_you_items_open_idx')
      .on(t.userId, t.createdAt)
      .where(sql`resolved_at is null`),
    uniqueIndex('needs_you_items_open_field_key')
      .on(t.applicationId, t.fieldSignature)
      .where(sql`resolved_at is null and kind = 'field'`),
    uniqueIndex('needs_you_items_open_application_key')
      .on(t.applicationId)
      .where(sql`resolved_at is null and kind = 'application'`),
    check('needs_you_items_kind_ck', sql`${t.kind} in ('field', 'application')`),
    check('needs_you_items_field_ck', sql`${t.kind} <> 'field' or ${t.fieldSignature} is not null`),
    check(
      'needs_you_items_resolution_kind_ck',
      sql`${t.resolutionKind} in ('answered_saved', 'answered_once', 'done', 'withdrawn')`,
    ),
    check(
      'needs_you_items_resolved_ck',
      sql`(${t.resolvedAt} is null) = (${t.resolutionKind} is null)`,
    ),
  ],
);

/** attempt_traces (user, T-405). Retention: 30 days (D-16), S3 lifecycle rule. */
export const attemptTraces = pgTable(
  'attempt_traces',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id')
      .references(() => applications.id, { onDelete: 'cascade' })
      .notNull(), // S1
    runtime: text('runtime').notNull(), // S1
    traceFileId: uuid('trace_file_id').references(() => files.id), // S3 P
    outcome: text('outcome').notNull(), // S1
    challengeDetected: boolean('challenge_detected'), // S1
    startedAt: timestamp('started_at', TZ).notNull(), // S1
    endedAt: timestamp('ended_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    index('attempt_traces_application_id_idx').on(t.applicationId),
    index('attempt_traces_trace_file_id_idx').on(t.traceFileId),

    index('attempt_traces_user_idx').on(t.userId),
    check('attempt_traces_runtime_ck', sql`${t.runtime} in ('extension', 'runner')`),
  ],
);

/** The states of an attempt that is not over (T-957). */
const NOT_OVER = sql.raw("('issued', 'bundle_served', 'permit_issued', 'submit_intent')");

/** auto_attempts (user, T-409). One Auto runner attempt: a one-time token (only its hash is stored), the target host and the attempt's state. Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const autoAttempts = pgTable(
  'auto_attempts',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }), // S1
    tokenHash: text('token_hash').notNull(), // S2
    targetHost: text('target_host').notNull(), // S0
    state: text('state').default('issued').notNull(), // S1
    submitIntentAt: timestamp('submit_intent_at', TZ), // S1
    taskArn: text('task_arn'), // S0
    result: jsonb('result'), // S1
    expiresAt: timestamp('expires_at', TZ).notNull(), // S1
    settledAt: timestamp('settled_at', TZ), // S1
    /** 'runner' or 'extension' (T-957); immutable. */
    channel: text('channel').default('runner').notNull(), // S1
    /** The paired browser of an extension attempt (`extension_pairings.pairing_id`); immutable. */
    pairingId: uuid('pairing_id'), // S1
    ...timestamps(),
  },
  (t) => [
    index('auto_attempts_user_id_idx').on(t.userId),

    index('auto_attempts_application_idx').on(t.applicationId),
    uniqueIndex('auto_attempts_active_key')
      .on(t.applicationId)
      .where(sql`${t.state} in ('issued', 'bundle_served', 'submit_intent')`),
    // T-957: the same with `permit_issued`. The key above goes once no release before it runs.
    uniqueIndex('auto_attempts_open_key')
      .on(t.applicationId)
      .where(sql`${t.state} in ${NOT_OVER}`),
    // T-957: a person's browser runs one send at a time.
    uniqueIndex('auto_attempts_extension_active_key')
      .on(t.userId)
      .where(sql`${t.channel} = 'extension' AND ${t.state} in ${NOT_OVER}`),
    check(
      'auto_attempts_state_ck',
      sql`${t.state} in ('issued', 'bundle_served', 'permit_issued', 'submit_intent', 'settled', 'expired')`,
    ),
    check(
      'auto_attempts_channel_ck',
      sql`${t.channel} in ('runner', 'extension') AND (${t.channel} = 'extension') = (${t.pairingId} is not null)`,
    ),
    check('auto_attempts_token_hash_ck', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check(
      'auto_attempts_intent_ck',
      sql`${t.state} <> 'submit_intent' OR ${t.submitIntentAt} is not null`,
    ),
  ],
);

/**
 * send_approvals (user, T-955 D1). Retention: with the account. The CURRENT send approval only; each
 * grant, widening, narrowing and withdrawal is an audit event. `approvalId` changes on each grant and
 * widening and rides on the send it authorises. No delete grant: withdrawal is an update. A guard
 * trigger lets a withdrawn row become active only with a new approval id (D2).
 */
export const sendApprovals = pgTable(
  'send_approvals',
  {
    id: pk(), // S0
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    approvalId: uuid('approval_id').notNull(), // S1
    status: text('status').notNull(), // S1
    textVersion: smallint('text_version').notNull(), // S0
    dailyLimit: smallint('daily_limit').notNull(), // S1
    minFit: smallint('min_fit').notNull(), // S1
    excludedCompanyIds: uuid('excluded_company_ids')
      .array()
      .notNull()
      .default(sql`'{}'`), // S1
    answerGroups: text('answer_groups')
      .array()
      .notNull()
      .default(sql`'{}'`), // S1
    grantedAt: timestamp('granted_at', TZ).notNull(), // S1
    changedAt: timestamp('changed_at', TZ).notNull(), // S1
    withdrawnAt: timestamp('withdrawn_at', TZ), // S1
    grantedClient: text('granted_client').notNull(), // S0
    ...timestamps(),
  },
  (t) => [
    unique('send_approvals_user_key').on(t.userId),
    check('send_approvals_status_ck', sql`${t.status} in ('active', 'withdrawn')`),
    check('send_approvals_text_version_ck', sql`${t.textVersion} >= 1`),
    check('send_approvals_daily_limit_ck', sql`${t.dailyLimit} between 1 and 20`),
    check('send_approvals_min_fit_ck', sql`${t.minFit} between 0 and 100`),
    check(
      'send_approvals_groups_ck',
      sql`${t.answerGroups} <@ ARRAY['contact', 'history', 'eligibility', 'self_id', 'consents']::text[]`,
    ),
    check('send_approvals_client_ck', sql`${t.grantedClient} in ('web', 'ios', 'android')`),
    check(
      'send_approvals_withdrawn_ck',
      sql`(${t.status} = 'withdrawn') = (${t.withdrawnAt} is not null)`,
    ),
  ],
);

/**
 * send_approval_profiles (user, T-955 condition 5). Retention: with the approval. The profiles one
 * approval covers; the composite FK to profiles(id, user_id) means only the user's own profiles can be
 * covered, and a deleted profile drops out.
 */
export const sendApprovalProfiles = pgTable(
  'send_approval_profiles',
  {
    id: pk(), // S0
    userId: uuid('user_id').notNull(), // S1
    profileId: uuid('profile_id').notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    unique('send_approval_profiles_key').on(t.userId, t.profileId),
    foreignKey({
      name: 'send_approval_profiles_approval_fk',
      columns: [t.userId],
      foreignColumns: [sendApprovals.userId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'send_approval_profiles_user_fk',
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'send_approval_profiles_profile_fk',
      columns: [t.profileId, t.userId],
      foreignColumns: [profiles.id, profiles.userId],
    }).onDelete('cascade'),
    index('send_approval_profiles_profile_idx').on(t.profileId, t.userId),
  ],
);
