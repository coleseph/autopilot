/** Domain: platform (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, ciphertext, hmac, pk, saltBytes, timestamps } from './columns.js';
import { users } from './identity.js';
import { profiles } from './profiles.js';
import { files } from './storage.js';

/** export_jobs (user, T-210). Retention: archive 7 days, row 1 year. */
export const exportJobs = pgTable(
  'export_jobs',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    status: text('status').notNull(), // S1
    fileId: uuid('file_id').references(() => files.id), // S3 P
    expiresAt: timestamp('expires_at', TZ).notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    index('export_jobs_file_id_idx').on(t.fileId),
    index('export_jobs_user_idx').on(t.userId),
  ],
);

/** deletion_requests (system, T-210). Retention: 3 years (proof of deletion). */
export const deletionRequests = pgTable(
  'deletion_requests',
  {
    id: pk(),
    userId: uuid('user_id'), // S1
    requestedAt: timestamp('requested_at', TZ), // S0
    scheduledFor: text('scheduled_for'), // S0
    completedAt: timestamp('completed_at', TZ), // S0
    status: text('status').notNull(), // S0
    /** Proof of deletion (T-210 design 3.3): hook names and times, object count, consent summary. */
    proof: jsonb('proof'), // S1
    ...timestamps(),
  },
  (t) => [
    index('deletion_requests_status_idx').on(t.status, t.scheduledFor),
    check(
      'deletion_requests_status_ck',
      sql`${t.status} in ('scheduled', 'cancelled', 'running', 'completed', 'failed')`,
    ),
  ],
);

/** audit_events (user, T-105). user_id is NULL only for system-actor events without a subject user (T-102). Retention: 3 years; user-subject rows deleted with the user except deletion proof. Append-only; users can read their own rows (T-512 transparency); no S2/S3 values in reason. */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: pk(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }), // S1
    actor: text('actor').notNull(), // S1
    action: text('action').notNull(), // S1
    targetType: text('target_type'), // S1
    targetId: text('target_id'), // S1
    reason: text('reason'), // S1 F
    traceId: text('trace_id'), // S1
    ipHash: hmac('ip_hash'), // S2 H
    /** Provider session id of the web request that acted (CO-22); NULL for system actors. */
    sessionId: text('session_id'), // S1
    ...timestamps(),
  },
  (t) => [
    index('audit_events_user_created_idx').on(t.userId, t.createdAt),
    index('audit_events_export_idx').on(t.createdAt, t.id),
    // T-805 3b: NOT VALID in 0092; the schema lists it so drizzle's snapshot matches. VALIDATE is CO-29.
    check(
      'audit_events_trace_id_w3c',
      sql`${t.traceId} IS NULL OR ${t.traceId} ~ '^[0-9a-f]{32}$'`,
    ),
  ],
);

/** llm_calls (user, T-106). Retention: 18 months. No prompt or completion text in prod. user_id NULL for shared job-enrichment calls. */
export const llmCalls = pgTable(
  'llm_calls',
  {
    id: pk(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }), // S1
    route: text('route'), // S1
    model: text('model'), // S1
    effort: text('effort'), // S1
    inputTokens: bigint('input_tokens', { mode: 'number' }), // S1
    outputTokens: bigint('output_tokens', { mode: 'number' }), // S1
    costUsdMicros: bigint('cost_usd_micros', { mode: 'number' }), // S1
    promptVersion: text('prompt_version'), // S1
    cacheHit: boolean('cache_hit').default(false).notNull(), // S1
    outcome: text('outcome'), // S1
    traceId: text('trace_id'), // S1
    transport: text('transport'), // S1
    ...timestamps(),
  },
  (t) => [
    index('llm_calls_user_created_idx').on(t.userId, t.createdAt),
    check('llm_calls_trace_id_w3c', sql`${t.traceId} IS NULL OR ${t.traceId} ~ '^[0-9a-f]{32}$'`),
  ],
);

/**
 * llm_spend_days (system, T-712). Settled model spend per UTC day, one row per user and one per
 * route. Read and written only inside the llm_budget_* SECURITY DEFINER functions (gate
 * app.llm_budget); the app and worker roles have no grants. Rows older than 35 days are pruned by
 * llm_budget_reserve.
 */
export const llmSpendDays = pgTable(
  'llm_spend_days',
  {
    id: pk(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }), // S1
    route: text('route'), // S0
    day: date('day', { mode: 'string' }).notNull(), // S0
    spentMicros: bigint('spent_micros', { mode: 'number' }).default(0).notNull(), // S1
    /** T-980: a user's background share (match scoring, email reading); spentMicros is the people share. */
    backgroundMicros: bigint('background_micros', { mode: 'number' }).default(0).notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    index('llm_spend_days_user_id_idx').on(t.userId),

    uniqueIndex('llm_spend_days_user_day_key')
      .on(t.userId, t.day)
      .where(sql`route IS NULL`),
    uniqueIndex('llm_spend_days_route_day_key')
      .on(t.route, t.day)
      .where(sql`user_id IS NULL`),
    check('llm_spend_days_scope_ck', sql`num_nonnulls(${t.userId}, ${t.route}) = 1`),
    check('llm_spend_days_spent_ck', sql`${t.spentMicros} >= 0`),
    check('llm_spend_days_background_ck', sql`${t.backgroundMicros} >= 0`),
  ],
);

/**
 * llm_reservations (system, T-712). Worst-case cost held for one model call between the budget
 * check and the ledger write; open ones count against the day's budgets until they expire. Same
 * access rule as llm_spend_days. Rows older than 2 days are pruned by llm_budget_reserve.
 */
export const llmReservations = pgTable(
  'llm_reservations',
  {
    id: pk(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }), // S1
    route: text('route').notNull(), // S0
    day: date('day', { mode: 'string' }).notNull(), // S0
    worstMicros: bigint('worst_micros', { mode: 'number' }).notNull(), // S1
    actualMicros: bigint('actual_micros', { mode: 'number' }), // S1
    state: text('state').default('open').notNull(), // S0
    expiresAt: timestamp('expires_at', TZ).notNull(), // S0
    /** A batch hold (T-713 part 3): shared, up to 26 hours, at most 2 open per route. */
    batch: boolean('batch').default(false).notNull(), // S0
    /** T-980: whose share the hold counts against: 'people' (someone waits) or 'background'. */
    share: text('share').default('people').notNull(), // S0
    /** T-980: the pot ('people' | 'background') it counts against; null for a hold of an older process. */
    pot: text('pot'), // S0
    ...timestamps(),
  },
  (t) => [
    index('llm_reservations_user_id_idx').on(t.userId),

    index('llm_reservations_route_open_idx')
      .on(t.route, t.day)
      .where(sql`state = 'open'`),
    index('llm_reservations_user_open_idx')
      .on(t.userId, t.day)
      .where(sql`state = 'open'`),
    check('llm_reservations_state_ck', sql`${t.state} IN ('open', 'settled', 'released')`),
    check('llm_reservations_share_ck', sql`${t.share} IN ('people', 'background')`),
    check('llm_reservations_pot_ck', sql`${t.pot} IS NULL OR ${t.pot} IN ('people', 'background')`),
    check(
      'llm_reservations_micros_ck',
      sql`${t.worstMicros} >= 0 AND (${t.actualMicros} IS NULL OR ${t.actualMicros} >= 0)`,
    ),
  ],
);

/**
 * llm_response_cache (system, T-712). Shared responses of all-S0 routes only (job text in, job
 * facts out), keyed by `shared:` + fixture key. Per-user responses never reach this table.
 */
export const llmResponseCache = pgTable(
  'llm_response_cache',
  {
    id: pk(),
    cacheKey: text('cache_key').notNull(), // S0
    route: text('route').notNull(), // S0
    value: jsonb('value').notNull(), // S0
    expiresAt: timestamp('expires_at', TZ).notNull(), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('llm_response_cache_key').on(t.cacheKey),
    check('llm_response_cache_key_ck', sql`${t.cacheKey} ~ '^shared:[0-9a-f]{24}$'`),
  ],
);

/**
 * llm_batches (system, T-713 part 3). One row per submitted Message Batch: provider id, the budget
 * hold it spends, item count and state. No request body and nothing about a user. Worker access is
 * system scope `enrich_batch` only. Retention: 30 days.
 */
export const llmBatches = pgTable(
  'llm_batches',
  {
    id: pk(),
    route: text('route').notNull(), // S0
    providerBatchId: text('provider_batch_id').notNull(), // S0
    reservationId: uuid('reservation_id').notNull(), // S0
    /** The batches submitted together for one set of jobs (one per route); collected together. */
    groupId: uuid('group_id').notNull(), // S0
    itemCount: integer('item_count').notNull(), // S0
    /** submitted | collected | expired */
    state: text('state').default('submitted').notNull(), // S0
    collectedAt: timestamp('collected_at', TZ), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('llm_batches_provider_key').on(t.providerBatchId),
    index('llm_batches_group_idx').on(t.groupId),
    index('llm_batches_open_idx')
      .on(t.route, t.createdAt)
      .where(sql`state = 'submitted'`),
    check('llm_batches_state_ck', sql`${t.state} IN ('submitted', 'collected', 'expired')`),
    check('llm_batches_items_ck', sql`${t.itemCount} BETWEEN 1 AND 2000`),
    check('llm_batches_route_ck', sql`${t.route} ~ '^[A-Za-z][A-Za-z0-9_]{0,63}$'`),
    check('llm_batches_provider_id_ck', sql`${t.providerBatchId} ~ '^[A-Za-z0-9_-]{1,128}$'`),
  ],
);

/** usage_ledger (user, T-508). Retention: 7 years (billing records). */
export const usageLedger = pgTable(
  'usage_ledger',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    meter: text('meter').notNull(), // S1
    quantity: bigint('quantity', { mode: 'number' }).notNull(), // S1
    period: text('period'), // S1
    /** pending | sent | local | expired | voided (T-508 part 3b, migration 0040). */
    meterState: text('meter_state').notNull().default('pending'), // S1
    meterSentAt: timestamp('meter_sent_at', TZ), // S1
    /** The act this row counts (application id); one row per (meter, act). */
    sourceId: uuid('source_id'), // S1
    ...timestamps(),
  },
  (t) => [
    index('usage_ledger_user_idx').on(t.userId),
    uniqueIndex('usage_ledger_source_key').on(t.meter, t.sourceId),
    index('usage_ledger_meter_pending_idx')
      .on(t.userId, t.createdAt)
      .where(sql`${t.meterState} = 'pending'`),
    check(
      'usage_ledger_meter_state_ck',
      sql`${t.meterState} IN ('pending', 'sent', 'local', 'expired', 'voided')`,
    ),
  ],
);

/** subscriptions (user, T-508). Retention: 7 years (billing records). Card data never touches our systems (Stripe Checkout/Elements). */
export const subscriptions = pgTable(
  'subscriptions',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    stripeCustomerId: text('stripe_customer_id'), // S2
    stripeSubscriptionId: text('stripe_subscription_id'), // S2
    plan: text('plan'), // S1
    status: text('status').notNull(), // S1
    currentPeriodEnd: text('current_period_end'), // S1 (superseded by period_end, T-508)
    priceLookupKey: text('price_lookup_key'), // S1
    stripeStatus: text('stripe_status'), // S1
    cancelAtPeriodEnd: boolean('cancel_at_period_end').default(false).notNull(), // S1
    periodEnd: timestamp('period_end', TZ), // S1
    blockedReason: text('blocked_reason'), // S1
    syncedAt: timestamp('synced_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    index('subscriptions_user_idx').on(t.userId),
    uniqueIndex('subscriptions_stripe_subscription_key')
      .on(t.stripeSubscriptionId)
      .where(sql`${t.stripeSubscriptionId} IS NOT NULL`),
    check(
      'subscriptions_blocked_reason_ck',
      sql`${t.blockedReason} IS NULL OR ${t.blockedReason} IN ('duplicate_payment_method')`,
    ),
  ],
);

/** entitlements (user, T-508). Written only by the billing worker; the API reads plan limits here. */
export const entitlements = pgTable(
  'entitlements',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    planKey: text('plan_key').notNull(), // S1
    catalogVersion: integer('catalog_version').notNull(), // S1
    dailyCap: integer('daily_cap').notNull(), // S1
    weeklyCap: integer('weekly_cap').notNull(), // S1
    voiceMinutesMonth: integer('voice_minutes_month').notNull(), // S1
    agentDraftsWeek: integer('agent_drafts_week').notNull(), // S1
    stripeSubscriptionId: text('stripe_subscription_id'), // S2
    source: text('source').notNull(), // S1
    computedAt: timestamp('computed_at', TZ).defaultNow().notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('entitlements_user_key').on(t.userId),
    check('entitlements_plan_key_ck', sql`${t.planKey} in ('free', 'pro')`),
    check('entitlements_source_ck', sql`${t.source} in ('stripe', 'free_default')`),
  ],
);

/** billing_customers (system, T-508): Stripe customer to user, for webhooks. */
export const billingCustomers = pgTable(
  'billing_customers',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    stripeCustomerId: text('stripe_customer_id').notNull(), // S2
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('billing_customers_user_key').on(t.userId),
    uniqueIndex('billing_customers_customer_key').on(t.stripeCustomerId),
  ],
);

/** payment_fingerprints (system, T-508): one active paid subscription per card (AB-06). */
export const paymentFingerprints = pgTable(
  'payment_fingerprints',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    stripeSubscriptionId: text('stripe_subscription_id').notNull(), // S2
    fingerprintHmac: hmac('fingerprint_hmac').notNull(), // S2 H
    keyVersion: integer('key_version').default(1).notNull(), // S0
    active: boolean('active').notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('payment_fingerprints_subscription_key').on(t.stripeSubscriptionId),
    uniqueIndex('payment_fingerprints_active_key')
      .on(t.fingerprintHmac)
      .where(sql`${t.active}`),
    index('payment_fingerprints_user_idx').on(t.userId),
  ],
);

/**
 * email_fingerprints (user, CO-24 AB-06). Retention: with the user, or with the profile for a
 * contact row. A keyed HMAC of the canonical form of an account email or a profile's contact email,
 * so two accounts that use the same mailbox can be told apart from two that do not without any
 * account reading another's address. Reached across users only through
 * app_email_fingerprint_elsewhere(), which returns counts and no ids. Rows carry the key version
 * and are compared only within one version.
 */
export const emailFingerprints = pgTable(
  'email_fingerprints',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    kind: text('kind').notNull(), // S1
    sourceId: uuid('source_id').references(() => profiles.id, { onDelete: 'cascade' }), // S1
    canonHmac: hmac('canon_hmac').notNull(), // S2 H
    keyVersion: integer('key_version').notNull(), // S0
    ...timestamps(),
  },
  (t) => [
    index('email_fingerprints_source_id_idx').on(t.sourceId),

    uniqueIndex('email_fingerprints_account_key')
      .on(t.userId, t.keyVersion)
      .where(sql`${t.kind} = 'account'`),
    uniqueIndex('email_fingerprints_contact_key')
      .on(t.sourceId, t.keyVersion)
      .where(sql`${t.kind} = 'contact'`),
    index('email_fingerprints_lookup_idx').on(t.canonHmac, t.keyVersion),
    index('email_fingerprints_user_idx').on(t.userId),
    check('email_fingerprints_kind_ck', sql`${t.kind} in ('account', 'contact')`),
    check(
      'email_fingerprints_source_ck',
      sql`(${t.kind} = 'contact') = (${t.sourceId} is not null)`,
    ),
  ],
);

/**
 * account_flags (system, CO-27 AB-06). Retention: with the user. One row per user and kind when the
 * account's mailbox is held by another account (CO-24). No app, worker or analytics role can read or
 * write it: only the owner's definer functions, behind the app.account_flags gate, so a user can
 * never see their own flag. A flag only lowers abuse-sensitive weight; support clears it.
 */
export const accountFlags = pgTable(
  'account_flags',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    kind: text('kind').notNull(), // S1
    clearedAt: timestamp('cleared_at', TZ), // S1
    clearedBy: uuid('cleared_by'), // S1
    clearedRef: text('cleared_ref'), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('account_flags_user_kind_key').on(t.userId, t.kind),
    check('account_flags_kind_ck', sql`${t.kind} in ('shared_mailbox')`),
    check('account_flags_cleared_ck', sql`(${t.clearedAt} is null) = (${t.clearedRef} is null)`),
  ],
);

/** T-508 part 2c: cards support cleared for one account after a duplicate-card block. */
export const billingCardExceptions = pgTable(
  'billing_card_exceptions',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    fingerprintHmac: hmac('fingerprint_hmac').notNull(), // S2 H
    keyVersion: integer('key_version').notNull(), // S0
    ticketRef: text('ticket_ref').notNull(), // S1
    grantedBy: uuid('granted_by').notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('billing_card_exceptions_user_card_key').on(t.userId, t.fingerprintHmac),
    check('billing_card_exceptions_ticket_ck', sql`${t.ticketRef} ~ '^[A-Za-z0-9-]{1,40}$'`),
  ],
);

/** stripe_webhook_events (system, T-508). Retention: 90 days. */
export const stripeWebhookEvents = pgTable(
  'stripe_webhook_events',
  {
    id: pk(),
    stripeEventId: text('stripe_event_id'), // S1
    type: text('type'), // S0
    payloadSha256: text('payload_sha256').notNull(), // S1
    processedAt: timestamp('processed_at', TZ), // S0
    stripeCreated: timestamp('stripe_created', TZ), // S0
    customerId: text('customer_id'), // S2
    attempts: integer('attempts').default(0).notNull(), // S0
    ...timestamps(),
  },
  (t) => [uniqueIndex('stripe_webhook_events_event_key').on(t.stripeEventId)],
);

/** feature_flags (global, T-111). Retention: kept. */
export const featureFlags = pgTable(
  'feature_flags',
  {
    id: pk(),
    key: text('key').notNull(), // S0
    description: text('description'), // S0
    defaultValue: jsonb('default_value'), // S0
    rollout: jsonb('rollout'), // S0
    ...timestamps(),
  },
  (t) => [uniqueIndex('feature_flags_key_key').on(t.key)],
);

/** feature_flag_overrides (user, T-111). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const featureFlagOverrides = pgTable(
  'feature_flag_overrides',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    flagKey: text('flag_key').notNull(), // S0
    value: text('value'), // S1
    setBy: text('set_by'), // S1
    ...timestamps(),
  },
  (t) => [uniqueIndex('feature_flag_overrides_user_flag_key').on(t.userId, t.flagKey)],
);

/** outbox (system, T-107). Retention: 7 days after delivery. RLS on user_id for inserts from request transactions; drained by a system role with audited scope (T-102). */
export const outbox = pgTable(
  'outbox',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    topic: text('topic').notNull(), // S0
    payload: jsonb('payload'), // S1
    idempotencyKey: text('idempotency_key'), // S1
    status: text('status').notNull(), // S0
    attempts: integer('attempts').default(0).notNull(), // S0
    availableAt: timestamp('available_at', TZ), // S0
    lastErrorCode: text('last_error_code'), // S0: error code token of the last failed delivery (T-711)
    leaseId: uuid('lease_id'), // S0: fencing token of the current claim (T-711)
    // S0: the W3C trace id of the work that queued the row (T-805); generated from payload.trace
    traceId: text('trace_id').generatedAlwaysAs(
      sql`substring("payload" -> 'trace' ->> 'traceparent' FROM 4 FOR 32)`,
    ),
    ...timestamps(),
  },
  (t) => [
    index('outbox_user_idx').on(t.userId),
    index('outbox_trace_id_idx')
      .on(t.traceId)
      .where(sql`trace_id IS NOT NULL`),
    uniqueIndex('outbox_idempotency_key_key').on(t.idempotencyKey),
    index('outbox_claim_topic_idx')
      .on(t.topic, t.availableAt)
      .where(sql`status = 'pending'`),
    index('outbox_pending_idx')
      .on(t.availableAt)
      .where(sql`status = 'pending'`),
  ],
);

/** notifications (user, T-509). Retention: 90 days. */
export const notifications = pgTable(
  'notifications',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    channel: text('channel').notNull(), // S1
    kind: text('kind').notNull(), // S1
    payload: jsonb('payload'), // S1
    dedupeKey: text('dedupe_key'), // S1
    sentAt: timestamp('sent_at', TZ), // S1
    /** Push targets that already accepted this notification, so a retry skips them (T-934). */
    pushSentTo: uuid('push_sent_to')
      .array()
      .notNull()
      .default(sql`'{}'`), // S1
    ...timestamps(),
  },
  (t) => [uniqueIndex('notifications_user_dedupe_key').on(t.userId, t.dedupeKey)],
);

/** push_subscriptions (user, T-509). Retention: until revoked or expired. */
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    endpoint: text('endpoint'), // S2
    p256dh: text('p256dh'), // S2
    encAuthSecret: ciphertext('enc_auth_secret'), // S2 K
    /** 'webpush', 'apns' or 'fcm'. Nullable until migration B makes it NOT NULL (T-934). */
    provider: text('provider').default('webpush'), // S0
    /** The phone pairing (extension_pairings.pairing_id) a native token belongs to. No FK: that column is not unique (T-934 D2). */
    pairingId: uuid('pairing_id'), // S1
    /** The APNs or FCM device token, sealed under the notify key. */
    encDeviceToken: ciphertext('enc_device_token'), // S2 K
    /** Keyed hash of the device token, for dedupe and the cross-account claim. */
    deviceTokenHash: hmac('device_token_hash'), // S2 H
    /** 'sandbox' or 'production'; apns rows only. */
    apnsEnv: text('apns_env'), // S0
    ...timestamps(),
  },
  (t) => [
    index('push_subscriptions_user_idx').on(t.userId),
    check('push_subscriptions_provider_ck', sql`${t.provider} IN ('webpush', 'apns', 'fcm')`),
    check(
      'push_subscriptions_apns_env_ck',
      sql`${t.apnsEnv} IS NULL OR ${t.apnsEnv} IN ('sandbox', 'production')`,
    ),
    check(
      'push_subscriptions_shape_ck',
      sql`CASE
    WHEN ${t.provider} IS NULL OR ${t.provider} = 'webpush' THEN
      ${t.pairingId} IS NULL AND ${t.encDeviceToken} IS NULL AND ${t.deviceTokenHash} IS NULL AND ${t.apnsEnv} IS NULL
    WHEN ${t.provider} = 'apns' THEN
      ${t.pairingId} IS NOT NULL AND ${t.encDeviceToken} IS NOT NULL AND ${t.deviceTokenHash} IS NOT NULL
      AND ${t.apnsEnv} IS NOT NULL
      AND ${t.endpoint} IS NULL AND ${t.p256dh} IS NULL AND ${t.encAuthSecret} IS NULL
    WHEN ${t.provider} = 'fcm' THEN
      ${t.pairingId} IS NOT NULL AND ${t.encDeviceToken} IS NOT NULL AND ${t.deviceTokenHash} IS NOT NULL
      AND ${t.apnsEnv} IS NULL
      AND ${t.endpoint} IS NULL AND ${t.p256dh} IS NULL AND ${t.encAuthSecret} IS NULL
    ELSE false
  END`,
    ),
    uniqueIndex('push_subscriptions_pairing_key')
      .on(t.pairingId)
      .where(sql`${t.pairingId} IS NOT NULL`),
    uniqueIndex('push_subscriptions_token_key')
      .on(t.provider, t.deviceTokenHash)
      .where(sql`${t.deviceTokenHash} IS NOT NULL`),
  ],
);

/**
 * notification_unsubscribe_tokens (system, T-717). One row per user: the HMAC (under K_notify) of
 * the user's current unsubscribe token. The token itself is derived, never stored; rotating bumps
 * `generation`. Reached only through the notify_* definer functions. Retention: with the user.
 */
export const notificationUnsubscribeTokens = pgTable(
  'notification_unsubscribe_tokens',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    tokenHash: hmac('token_hash'), // S2 H
    generation: integer('generation').notNull().default(1), // S0
    keyVersion: integer('key_version').notNull().default(1), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('notification_unsubscribe_tokens_user_key').on(t.userId),
    uniqueIndex('notification_unsubscribe_tokens_hash_key')
      .on(t.tokenHash)
      .where(sql`${t.tokenHash} IS NOT NULL`),
    check('notification_unsubscribe_tokens_generation_ck', sql`${t.generation} >= 1`),
  ],
);

/**
 * email_suppressions (system, T-717). Addresses that must never be mailed again: the normalised
 * address HMAC (never the address), why, and the SES message id hash it came from. Retention: kept
 * indefinitely (delivery proof), like contact_suppressions.
 */
export const emailSuppressions = pgTable(
  'email_suppressions',
  {
    id: pk(),
    addressHash: hmac('address_hash'), // S2 H
    reason: text('reason').notNull(), // S0
    sourceMessageIdHash: hmac('source_message_id_hash'), // S1 H
    keyVersion: integer('key_version').notNull().default(1), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('email_suppressions_address_key').on(t.addressHash),
    check(
      'email_suppressions_reason_ck',
      sql`${t.reason} in ('hard_bounce', 'complaint', 'soft_bounce_repeat', 'staff')`,
    ),
  ],
);

/** email_soft_bounces (system, T-717). Transient bounces by address hash. Retention: 7 days (pruned on write). */
export const emailSoftBounces = pgTable(
  'email_soft_bounces',
  {
    id: pk(),
    addressHash: hmac('address_hash'), // S2 H
    messageHash: hmac('message_hash'), // S1 H
    keyVersion: integer('key_version').notNull().default(1), // S0
    ...timestamps(),
  },
  (t) => [
    index('email_soft_bounces_address_idx').on(t.addressHash, t.createdAt),
    uniqueIndex('email_soft_bounces_message_key')
      .on(t.addressHash, t.messageHash)
      .where(sql`${t.messageHash} IS NOT NULL`),
  ],
);

/** staff_users (system, T-512). Retention: employment + 1 year. */
export const staffUsers = pgTable(
  'staff_users',
  {
    id: pk(),
    authSubject: text('auth_subject'), // S2
    email: text('email').notNull(), // S2
    role: text('role'), // S0
    disabledAt: timestamp('disabled_at', TZ), // S0
    sessionEpoch: integer('session_epoch').notNull().default(0), // S0
    /** T-953: may confirm what a site's terms allow. Granted only by an admin, audited as terms.grant. */
    termsConfirmer: boolean('terms_confirmer').notNull().default(false), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('staff_users_auth_subject_key').on(t.authSubject),
    check('staff_users_role_ck', sql`${t.role} in ('support', 'admin')`),
  ],
);

/** staff_security_keys (system, T-512). FIDO2 hardware keys; only a security-key AAGUID is accepted. Retention: employment + 1 year. */
export const staffSecurityKeys = pgTable(
  'staff_security_keys',
  {
    id: pk(),
    staffUserId: uuid('staff_user_id')
      .notNull()
      .references(() => staffUsers.id), // S0
    credentialId: text('credential_id').notNull(), // S2
    publicKey: text('public_key').notNull(), // S2
    aaguid: text('aaguid').notNull(), // S0
    signCount: bigint('sign_count', { mode: 'number' }).default(0).notNull(), // S0
    transports: text('transports').array(), // S0
    revokedAt: timestamp('revoked_at', TZ), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('staff_security_keys_credential_key').on(t.credentialId),
    index('staff_security_keys_staff_idx').on(t.staffUserId),
  ],
);

/** staff_enrolments (system, T-512). One-time codes an admin issues so a staff member can register a key; only the hash is stored. Retention: 30 days after expiry. */
export const staffEnrolments = pgTable(
  'staff_enrolments',
  {
    id: pk(),
    staffUserId: uuid('staff_user_id')
      .notNull()
      .references(() => staffUsers.id), // S0
    codeHash: text('code_hash').notNull(), // S2
    issuedBy: uuid('issued_by')
      .notNull()
      .references(() => staffUsers.id), // S0
    expiresAt: timestamp('expires_at', TZ).notNull(), // S0
    consumedAt: timestamp('consumed_at', TZ), // S0
    ...timestamps(),
  },
  (t) => [uniqueIndex('staff_enrolments_code_key').on(t.codeHash)],
);

/** staff_audit_events (system, T-512). Append-only record of staff actions that touch no single user. Retention: 3 years. */
export const staffAuditEvents = pgTable(
  'staff_audit_events',
  {
    id: pk(),
    staffUserId: uuid('staff_user_id').references(() => staffUsers.id), // S0
    action: text('action').notNull(), // S0
    detail: text('detail'), // S1
    traceId: text('trace_id'), // S0
    ...timestamps(),
  },
  (t) => [
    index('staff_audit_events_staff_idx').on(t.staffUserId, t.createdAt),
    index('staff_audit_events_export_idx').on(t.createdAt, t.id),
  ],
);

/** submission_terms_confirmations (system, T-953). A person's confirmation of one register entry, bound to its content hash; only a withdrawal changes a row. Kept (proof of what allowed a send). */
export const submissionTermsConfirmations = pgTable(
  'submission_terms_confirmations',
  {
    id: pk(),
    system: text('system').notNull(), // S0
    employer: text('employer'), // S0
    entryHash: text('entry_hash').notNull(), // S0
    registerVersion: text('register_version').notNull(), // S0
    capacity: text('capacity').notNull(), // S0
    /** T-754: what the confirmation is about. `fill` rows never count for sending. */
    subject: text('subject').default('send').notNull(), // S0
    confirmedBy: uuid('confirmed_by')
      .notNull()
      .references(() => staffUsers.id), // S0
    evidence: text('evidence').notNull(), // S1
    withdrawnAt: timestamp('withdrawn_at', TZ), // S0
    withdrawnBy: uuid('withdrawn_by').references(() => staffUsers.id), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('submission_terms_confirmations_active_key')
      .on(t.system, sql`coalesce(${t.employer}, '')`, t.entryHash)
      .where(sql`${t.withdrawnAt} IS NULL`),
    index('submission_terms_confirmations_confirmed_by_idx').on(t.confirmedBy),
    index('submission_terms_confirmations_withdrawn_by_idx').on(t.withdrawnBy),
    check('submission_terms_confirmations_capacity_ck', sql`${t.capacity} in ('owner', 'counsel')`),
    check(
      'submission_terms_confirmations_hash_ck',
      sql`${t.entryHash} ~ '^[0-9a-f]{64}$' AND length(${t.registerVersion}) between 1 and 40`,
    ),
    check(
      'submission_terms_confirmations_evidence_ck',
      sql`length(${t.evidence}) between 1 and 500`,
    ),
    check(
      'submission_terms_confirmations_withdrawn_ck',
      sql`(${t.withdrawnAt} IS NULL) = (${t.withdrawnBy} IS NULL)`,
    ),
  ],
);

/** terms_page_snapshots (system, T-953). One weekly fetch of a terms page: status, hash and the normalised text (capped at 256 KB). Retention: 1 year. */
export const termsPageSnapshots = pgTable(
  'terms_page_snapshots',
  {
    id: pk(),
    url: text('url').notNull(), // S0
    httpStatus: integer('http_status'), // S0
    textHash: text('text_hash'), // S0
    normalisedText: text('normalised_text'), // S0
    fetchedAt: timestamp('fetched_at', TZ).notNull(), // S0
    ...timestamps(),
  },
  (t) => [
    index('terms_page_snapshots_url_idx').on(t.url, t.fetchedAt),
    check(
      'terms_page_snapshots_text_ck',
      sql`(${t.textHash} IS NULL) = (${t.normalisedText} IS NULL) AND length(${t.normalisedText}) <= 262144`,
    ),
  ],
);

/** terms_review_tasks (system, T-953). A reason for a person to re-read a terms page. The watcher opens one; only staff close it, with a note. Kept. */
export const termsReviewTasks = pgTable(
  'terms_review_tasks',
  {
    id: pk(),
    url: text('url').notNull(), // S0
    kind: text('kind').notNull(), // S0
    entries: text('entries').array().notNull(), // S0
    oldHash: text('old_hash'), // S0
    newHash: text('new_hash'), // S0
    openedAt: timestamp('opened_at', TZ).notNull(), // S0
    closedAt: timestamp('closed_at', TZ), // S0
    closedBy: uuid('closed_by').references(() => staffUsers.id), // S0
    note: text('note'), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('terms_review_tasks_open_key')
      .on(t.url, t.kind)
      .where(sql`${t.closedAt} IS NULL`),
    index('terms_review_tasks_closed_by_idx').on(t.closedBy),
    check('terms_review_tasks_kind_ck', sql`${t.kind} in ('changed', 'unreachable', 'reread_due')`),
    check(
      'terms_review_tasks_closed_ck',
      sql`(${t.closedAt} IS NULL) = (${t.closedBy} IS NULL) AND (${t.closedAt} IS NULL) = (${t.note} IS NULL) AND (${t.note} IS NULL OR length(${t.note}) between 1 and 500)`,
    ),
  ],
);

/** user_audit_salts (system, CO-20). One random pseudonym salt per user for the audit export; no role but the export definer functions can read it. Deleted with the user. */
export const userAuditSalts = pgTable('user_audit_salts', {
  id: pk(),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }), // S1
  salt: saltBytes('salt')
    .notNull()
    .default(sql`sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()))`), // S2 N
  ...timestamps(),
});

/** audit_export_cursor (system, CO-20). Where the audit export stopped, per stream; moved only by app_audit_export_advance. Kept. */
export const auditExportCursor = pgTable('audit_export_cursor', {
  id: pk(),
  stream: text('stream').notNull().unique(), // S0
  seq: bigint('seq', { mode: 'number' }).default(0).notNull(), // S0
  afterCreatedAt: timestamp('after_created_at', TZ), // S0
  afterId: uuid('after_id'), // S0
  lastSha256: text('last_sha256'), // S0
  ...timestamps(),
});

/** audit_export_days (system, CO-20). Exported row counts per stream and UTC day, for the daily reconciliation. Kept. */
export const auditExportDays = pgTable(
  'audit_export_days',
  {
    id: pk(),
    stream: text('stream').notNull(), // S0
    day: date('day', { mode: 'string' }).notNull(), // S0
    rowCount: bigint('row_count', { mode: 'number' }).default(0).notNull(), // S0
    ...timestamps(),
  },
  (t) => [uniqueIndex('audit_export_days_key').on(t.stream, t.day)],
);

/** support_access_grants (user, T-512). Retention: 3 years. */
export const supportAccessGrants = pgTable(
  'support_access_grants',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    staffUserId: uuid('staff_user_id').references(() => staffUsers.id), // S1
    /** Legacy single scope (T-101); superseded by `scopes`, dropped in a later contract migration. */
    scope: text('scope'), // S1
    /** T-512: closed list of support scopes this grant allows (packages/contracts SUPPORT_SCOPES). */
    scopes: text('scopes').array(), // S1
    ticketRef: text('ticket_ref'), // S1
    reason: text('reason'), // S1 F
    expiresAt: timestamp('expires_at', TZ).notNull(), // S1
    revokedAt: timestamp('revoked_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [index('support_access_grants_user_idx').on(t.userId)],
);

/**
 * job_runs (system, T-703). One row per scheduled job: when it is next due, which worker task holds
 * its lease and until when, and how the last run ended. Claimed with FOR UPDATE SKIP LOCKED under
 * scope `job_scheduler`, so a job runs once per period however many tasks poll. Retention: kept
 * (one row per job name).
 */
export const jobRuns = pgTable(
  'job_runs',
  {
    name: text('name').primaryKey(), // S0: a SCHEDULED_JOBS name
    dueAt: timestamp('due_at', TZ).notNull(), // S0
    lockedBy: text('locked_by'), // S0: worker task id holding the lease
    lockedUntil: timestamp('locked_until', TZ), // S0
    leaseId: uuid('lease_id'), // S0: fencing token of the current claim
    lastStartedAt: timestamp('last_started_at', TZ), // S0
    lastOkAt: timestamp('last_ok_at', TZ), // S0
    lastErrorCode: text('last_error_code'), // S0: error code token of the last failed run
    ...timestamps(),
  },
  (t) => [
    check('job_runs_name_token', sql`${t.name} ~ '^[a-z_]{1,32}\\.[a-z_]{1,48}$'`),
    check(
      'job_runs_error_code_token',
      sql`${t.lastErrorCode} IS NULL OR ${t.lastErrorCode} ~ '^[A-Za-z0-9_.:-]{1,64}$'`,
    ),
    check(
      'job_runs_locked_by_token',
      sql`${t.lockedBy} IS NULL OR ${t.lockedBy} ~ '^[A-Za-z0-9_.:-]{1,128}$'`,
    ),
  ],
);

/**
 * worker_slots (system, T-702 executor identity). One row per (worker role, slot number): which task
 * holds the slot's lease and until when. A task runs DBOS under its slot's executor id; a slot nobody
 * takes again is recovered by a sweep. No RLS and no privilege for the worker role: only the
 * `app_worker_slot_*` SECURITY DEFINER functions (system scope `worker_slots`) touch it. Names,
 * numbers, task tokens and timings only. Retention: kept (a handful of rows per role).
 */
export const workerSlots = pgTable(
  'worker_slots',
  {
    role: text('role').notNull(), // S0: general | privacy
    slot: integer('slot').notNull(), // S0
    holder: text('holder'), // S0: worker task id holding the lease; null when free
    leaseId: uuid('lease_id'), // S0: fencing token of the current lease
    leaseUntil: timestamp('lease_until', TZ).notNull(), // S0
    lastSeenAt: timestamp('last_seen_at', TZ).defaultNow().notNull(), // S0
    sweptAt: timestamp('swept_at', TZ), // S0: when a sweep last recovered this slot's workflows
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.role, t.slot], name: 'worker_slots_pk' }),
    check('worker_slots_role_token', sql`${t.role} ~ '^[a-z]{1,16}$'`),
    check('worker_slots_slot_range', sql`${t.slot} BETWEEN 0 AND 63`),
    check(
      'worker_slots_holder_token',
      sql`${t.holder} IS NULL OR ${t.holder} ~ '^[A-Za-z0-9_.:-]{1,128}$'`,
    ),
  ],
);
