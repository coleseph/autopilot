/**
 * Billing persistence (T-508, docs/design/T-508.md sections 3 and 6).
 *
 * - `loadEntitlements` runs in the caller's user transaction and is the only source of plan limits
 *   for enforcement. A missing row means the free plan.
 * - `saveBillingState` runs only under `withSystemTx('billing_sync', userId)`: the app role has no
 *   write grant on entitlements or subscriptions, so a request can never grant itself a plan.
 */
import {
  FREE_ENTITLEMENTS,
  PLAN_KEYS,
  planForLookupKey,
  type Entitlements,
  type PlanKey,
  type SubscriptionState,
} from '@autopilot/core';
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

type EntitlementRow = {
  plan_key: string;
  catalog_version: number;
  daily_cap: number;
  weekly_cap: number;
  voice_minutes_month: number;
  agent_drafts_week: number;
  stripe_subscription_id: string | null;
};

const isPlanKey = (v: string): v is PlanKey => (PLAN_KEYS as readonly string[]).includes(v);

export async function loadEntitlements(tx: Tx, userId: string): Promise<Entitlements> {
  const res = await tx.execute<EntitlementRow>(sql`
    SELECT plan_key, catalog_version, daily_cap, weekly_cap, voice_minutes_month, agent_drafts_week,
           stripe_subscription_id
      FROM entitlements WHERE user_id = ${userId}`);
  const r = res.rows[0];
  if (r === undefined || !isPlanKey(r.plan_key)) return FREE_ENTITLEMENTS;
  return {
    planKey: r.plan_key,
    catalogVersion: r.catalog_version,
    dailyCap: r.daily_cap,
    weeklyCap: r.weekly_cap,
    voiceMinutesMonth: r.voice_minutes_month,
    agentDraftsWeek: r.agent_drafts_week,
    stripeSubscriptionId: r.stripe_subscription_id,
  };
}

export interface SyncedSubscription extends SubscriptionState {
  readonly stripeCustomerId: string;
  readonly cancelAtPeriodEnd: boolean;
}

/**
 * Writes the synced Stripe state and the entitlements computed from it, and returns the previous
 * plan so the caller can audit a change. Caller holds `withSystemTx('billing_sync', userId)`.
 */
export async function saveBillingState(
  tx: Tx,
  userId: string,
  input: {
    readonly subscriptions: readonly SyncedSubscription[];
    readonly entitlements: Entitlements;
    readonly now: Date;
  },
): Promise<{ previousPlan: PlanKey }> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`billing:${userId}`}, 0))`);
  const previous = await loadEntitlements(tx, userId);
  const now = input.now.toISOString();
  for (const s of input.subscriptions) {
    const periodEnd = s.periodEnd === null ? null : s.periodEnd.toISOString();
    await tx.execute(sql`
      INSERT INTO subscriptions (user_id, stripe_customer_id, stripe_subscription_id, plan, status,
                                 stripe_status, price_lookup_key, period_end, cancel_at_period_end,
                                 blocked_reason, synced_at)
      VALUES (${userId}, ${s.stripeCustomerId}, ${s.stripeSubscriptionId}, ${planForLookupKey(s.priceLookupKey)},
              ${s.status}, ${s.status}, ${s.priceLookupKey}, ${periodEnd}, ${s.cancelAtPeriodEnd},
              ${s.blockedReason}, ${now})
      ON CONFLICT (stripe_subscription_id) WHERE stripe_subscription_id IS NOT NULL DO UPDATE SET
        plan = excluded.plan, status = excluded.status, stripe_status = excluded.stripe_status,
        price_lookup_key = excluded.price_lookup_key, period_end = excluded.period_end,
        cancel_at_period_end = excluded.cancel_at_period_end,
        blocked_reason = coalesce(subscriptions.blocked_reason, excluded.blocked_reason),
        synced_at = excluded.synced_at
      WHERE subscriptions.user_id = excluded.user_id`);
  }
  const e = input.entitlements;
  const source = e.stripeSubscriptionId === null ? 'free_default' : 'stripe';
  await tx.execute(sql`
    INSERT INTO entitlements (user_id, plan_key, catalog_version, daily_cap, weekly_cap,
                              voice_minutes_month, agent_drafts_week, stripe_subscription_id,
                              source, computed_at)
    VALUES (${userId}, ${e.planKey}, ${e.catalogVersion}, ${e.dailyCap}, ${e.weeklyCap},
            ${e.voiceMinutesMonth}, ${e.agentDraftsWeek}, ${e.stripeSubscriptionId}, ${source}, ${now})
    ON CONFLICT (user_id) DO UPDATE SET
      plan_key = excluded.plan_key, catalog_version = excluded.catalog_version,
      daily_cap = excluded.daily_cap, weekly_cap = excluded.weekly_cap,
      voice_minutes_month = excluded.voice_minutes_month,
      agent_drafts_week = excluded.agent_drafts_week,
      stripe_subscription_id = excluded.stripe_subscription_id, source = excluded.source,
      computed_at = excluded.computed_at`);
  return { previousPlan: previous.planKey };
}

export interface BillingSubscriptionView {
  readonly status: string;
  readonly periodEnd: Date | null;
  readonly cancelAtPeriodEnd: boolean;
}

/** The subscription that grants the current plan, for the billing view; null on free. */
export async function loadGrantingSubscription(
  tx: Tx,
  userId: string,
  stripeSubscriptionId: string | null,
): Promise<BillingSubscriptionView | null> {
  if (stripeSubscriptionId === null) return null;
  const res = await tx.execute<{
    stripe_status: string | null;
    period_end: string | null;
    cancel_at_period_end: boolean;
  }>(sql`
    SELECT stripe_status, period_end::text, cancel_at_period_end FROM subscriptions
     WHERE user_id = ${userId} AND stripe_subscription_id = ${stripeSubscriptionId}`);
  const r = res.rows[0];
  if (r === undefined) return null;
  return {
    status: r.stripe_status ?? 'unknown',
    periodEnd: r.period_end === null ? null : new Date(r.period_end),
    cancelAtPeriodEnd: r.cancel_at_period_end,
  };
}

/** The user a Stripe customer belongs to. Caller holds `withSystemTx('billing_customer_lookup')`. */
export async function lookupBillingCustomer(
  tx: Tx,
  stripeCustomerId: string,
): Promise<string | null> {
  // Through the definer function (migration 0032): one id, no access to the table itself.
  const res = await tx.execute<{ id: string | null }>(
    sql`SELECT app_billing_customer_user(${stripeCustomerId}) AS id`,
  );
  return res.rows[0]?.id ?? null;
}

export interface StripeEventRecord {
  readonly stripeEventId: string;
  readonly type: string;
  readonly payloadSha256: string;
  readonly stripeCreated: Date;
  readonly customerId: string | null;
}

/**
 * Stores a verified event once (unique stripe_event_id). Returns false for a replay. The table is
 * system-owned without row security; only the worker role (any billing scope) can write it.
 */
export async function recordStripeEvent(tx: Tx, e: StripeEventRecord): Promise<boolean> {
  const res = await tx.execute(sql`
    INSERT INTO stripe_webhook_events (stripe_event_id, type, payload_sha256, stripe_created, customer_id)
    VALUES (${e.stripeEventId}, ${e.type}, ${e.payloadSha256}, ${e.stripeCreated.toISOString()},
            ${e.customerId})
    ON CONFLICT (stripe_event_id) DO NOTHING`);
  return (res.rowCount ?? 0) > 0;
}

const byteaArray = (hmacs: readonly Uint8Array[]) =>
  sql`ARRAY[${sql.join(
    hmacs.map((h) => sql`${Buffer.from(h)}`),
    sql`, `,
  )}]::bytea[]`;

/**
 * Whether another user holds an active subscription on this card (S1, AB-06), through the
 * app_card_active_elsewhere(bytea[], uuid) definer function: yes or no, no rows. `hmacs` is the
 * card under every retained K_billing version, so a key rotation never lets a duplicate through.
 * Caller holds `billing_sync`.
 */
export async function cardActiveElsewhere(
  tx: Tx,
  hmacs: readonly Uint8Array[],
  userId: string,
): Promise<boolean> {
  if (hmacs.length === 0) throw new Error('at least one card hash');
  const res = await tx.execute<{ found: boolean }>(
    sql`SELECT app_card_active_elsewhere(${byteaArray(hmacs)}, ${userId}::uuid) AS found`,
  );
  return res.rows[0]?.found === true;
}

/** The Stripe customer linked to this user, or null. Caller holds `billing_sync` for the user. */
export async function loadBillingCustomerId(tx: Tx, userId: string): Promise<string | null> {
  const res = await tx.execute<{ stripe_customer_id: string }>(sql`
    SELECT stripe_customer_id FROM billing_customers WHERE user_id = ${userId}`);
  return res.rows[0]?.stripe_customer_id ?? null;
}

/**
 * Link the Stripe customer created at checkout to its user, once. A concurrent or earlier link
 * wins (ON CONFLICT DO NOTHING), and the stored id is returned, so every caller uses one customer.
 * Caller holds `billing_sync` for the user.
 */
export async function linkBillingCustomer(
  tx: Tx,
  userId: string,
  stripeCustomerId: string,
): Promise<string> {
  await tx.execute(sql`
    INSERT INTO billing_customers (user_id, stripe_customer_id)
    VALUES (${userId}, ${stripeCustomerId})
    ON CONFLICT (user_id) DO NOTHING`);
  const stored = await loadBillingCustomerId(tx, userId);
  if (stored === null) throw new Error('billing customer link not visible after insert');
  return stored;
}

/** A PG unique violation on `constraint`, through Drizzle's wrapping (`.cause`). */
function isUniqueViolation(err: unknown, constraint: string): boolean {
  for (let e: unknown = err, depth = 0; e !== null && e !== undefined && depth < 4; depth += 1) {
    const pg = e as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (pg.code === '23505' && pg.constraint === constraint) return true;
    e = pg.cause;
  }
  return false;
}

/** One card under one K_billing version. */
export interface CardHash {
  readonly hmac: Uint8Array;
  readonly keyVersion: number;
}

export interface FingerprintClaim {
  readonly stripeSubscriptionId: string;
  /** The card under every retained key version; the first is the current one and is stored. */
  readonly hashes: readonly CardHash[];
  /** The subscription grants (or would grant) a plan, so it should hold the card. */
  readonly wantsActive: boolean;
}

/**
 * `excepted`: support cleared this card for this account after a block (part 2c), so it may pay
 * here although another account holds it; the row stays inactive (the other account keeps it).
 */
export type FingerprintOutcome = 'active' | 'inactive' | 'duplicate' | 'excepted';

/** Has support cleared this card for this user? Caller holds `billing_sync` (own rows only). */
export async function hasCardException(
  tx: Tx,
  userId: string,
  hmacs: readonly Uint8Array[],
): Promise<boolean> {
  const res = await tx.execute<{ found: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM billing_card_exceptions
                    WHERE user_id = ${userId} AND fingerprint_hmac = ANY(${byteaArray(hmacs)})) AS found`);
  return res.rows[0]?.found === true;
}

/**
 * Records which card each subscription pays with and claims the card for the granting ones
 * (S1, AB-06). Caller holds `withSystemTx('billing_sync', userId)`.
 *
 * - Serialised per card with `pg_advisory_xact_lock('billing:fp:<current hmac>')`, so two users'
 *   syncs on one card cannot both pass the check.
 * - A card that another user's active subscription holds, under any retained key version, is a
 *   duplicate: the row is stored inactive and the caller blocks the subscription, unless support
 *   cleared that card for this user (`excepted`).
 * - The partial unique index is the backstop. A unique violation on it (a race the lock did not
 *   cover) is a duplicate too, never a crash or a retry (watchdog carry-over 3). It runs in a
 *   savepoint so the transaction survives it.
 * - One user with two granting subscriptions on one card keeps one active row; the other is
 *   inactive and not blocked (it is the same payer).
 */
export async function claimPaymentFingerprint(
  tx: Tx,
  userId: string,
  claim: FingerprintClaim,
): Promise<FingerprintOutcome> {
  const current = claim.hashes[0];
  if (current === undefined) throw new Error('at least one card hash');
  const all = claim.hashes.map((h) => h.hmac);
  const hmac = Buffer.from(current.hmac);
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`billing:fp:${hmac.toString('hex')}`}, 0))`,
  );
  const upsert = (db: Tx, active: boolean) =>
    db.execute(sql`
      INSERT INTO payment_fingerprints (user_id, stripe_subscription_id, fingerprint_hmac, key_version, active)
      VALUES (${userId}, ${claim.stripeSubscriptionId}, ${hmac}, ${current.keyVersion}, ${active})
      ON CONFLICT (stripe_subscription_id) DO UPDATE SET
        fingerprint_hmac = excluded.fingerprint_hmac, key_version = excluded.key_version,
        active = excluded.active
      WHERE payment_fingerprints.user_id = excluded.user_id`);
  if (!claim.wantsActive) {
    await upsert(tx, false);
    return 'inactive';
  }
  if (await cardActiveElsewhere(tx, all, userId)) {
    await upsert(tx, false);
    return (await hasCardException(tx, userId, all)) ? 'excepted' : 'duplicate';
  }
  const own = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM payment_fingerprints
     WHERE fingerprint_hmac = ANY(${byteaArray(all)}) AND active
       AND stripe_subscription_id <> ${claim.stripeSubscriptionId}`);
  if ((own.rows[0]?.n ?? 0) > 0) {
    await upsert(tx, false);
    return 'inactive';
  }
  try {
    await tx.transaction((sp) => upsert(sp, true));
    return 'active';
  } catch (err) {
    if (!isUniqueViolation(err, 'payment_fingerprints_active_key')) throw err;
    await upsert(tx, false);
    return (await hasCardException(tx, userId, all)) ? 'excepted' : 'duplicate';
  }
}

const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9]{1,64}$/u;

/** Releases the card of every subscription of this user not in `keep` (canceled or gone). */
export async function releasePaymentFingerprints(
  tx: Tx,
  userId: string,
  keep: readonly string[],
): Promise<void> {
  if (!keep.every((id) => SUBSCRIPTION_ID.test(id))) throw new Error('bad subscription id');
  await tx.execute(sql`
    UPDATE payment_fingerprints SET active = false
     WHERE user_id = ${userId} AND active
       AND NOT (stripe_subscription_id = ANY(${`{${keep.join(',')}}`}::text[]))`);
}

/**
 * Users to re-sync from Stripe (nightly reconcile, design section 5): every paid entitlement and
 * every subscription synced or changed since `since`. `stale` means the last sync is older than
 * `staleBefore` (an alert). Through app_billing_reconcile_users(); caller holds `billing_reconcile`.
 */
export async function listBillingReconcileUsers(
  tx: Tx,
  since: Date,
  staleBefore: Date,
): Promise<{ userId: string; stale: boolean }[]> {
  const res = await tx.execute<{ user_id: string; stale: boolean }>(sql`
    SELECT user_id, stale FROM app_billing_reconcile_users(
      ${since.toISOString()}::timestamptz, ${staleBefore.toISOString()}::timestamptz)`);
  return res.rows.map((r) => ({ userId: r.user_id, stale: r.stale }));
}

/** Metered units (T-508 section 8). Only applications are reported to Stripe today. */
export const USAGE_METERS = ['applications_submitted', 'voice_seconds', 'agent_drafts'] as const;
export type UsageMeter = (typeof USAGE_METERS)[number];
export const STRIPE_REPORTED_METER: UsageMeter = 'applications_submitted';

export interface UsageRecord {
  readonly userId: string;
  readonly meter: UsageMeter;
  readonly quantity: number;
  /** The act counted (an application id): a second record for the same act is a no-op. */
  readonly sourceId: string;
  readonly at: Date;
}

/**
 * Append one usage row in the caller's transaction (the same one as the act). Meters Stripe does
 * not bill stay `local`. A row voided by an undo comes back to `pending` when the act happens
 * again (a re-submit). Returns false when this act is already counted.
 */
export async function recordUsage(tx: Tx, r: UsageRecord): Promise<boolean> {
  if (!Number.isSafeInteger(r.quantity) || r.quantity <= 0) throw new Error('usage quantity');
  const state = r.meter === STRIPE_REPORTED_METER ? 'pending' : 'local';
  const period = r.at.toISOString().slice(0, 7);
  const at = r.at.toISOString();
  const res = await tx.execute(sql`
    INSERT INTO usage_ledger (user_id, meter, quantity, period, source_id, meter_state, created_at)
    VALUES (${r.userId}, ${r.meter}, ${r.quantity}, ${period}, ${r.sourceId}, ${state},
            ${at}::timestamptz)
    ON CONFLICT (meter, source_id) DO UPDATE
       SET meter_state = excluded.meter_state, quantity = excluded.quantity,
           period = excluded.period, created_at = excluded.created_at
     WHERE usage_ledger.meter_state = 'voided' AND usage_ledger.user_id = excluded.user_id`);
  return (res.rowCount ?? 0) > 0;
}

export type VoidOutcome = 'voided' | 'already_sent' | 'none';

/**
 * The act was undone: a still-pending row is voided and never sent. A row Stripe already has
 * returns `already_sent`, which the caller audits for a manual credit (runbook).
 */
export async function voidUsage(
  tx: Tx,
  userId: string,
  meter: UsageMeter,
  sourceId: string,
): Promise<VoidOutcome> {
  const res = await tx.execute<{ before: string }>(sql`
    WITH target AS (
      SELECT id, meter_state FROM usage_ledger
       WHERE user_id = ${userId} AND meter = ${meter} AND source_id = ${sourceId}
       FOR UPDATE
    ), voided AS (
      UPDATE usage_ledger u SET meter_state = 'voided'
        FROM target t WHERE u.id = t.id AND t.meter_state = 'pending'
    )
    SELECT meter_state AS before FROM target`);
  const before = res.rows[0]?.before;
  if (before === 'pending') return 'voided';
  if (before === 'sent') return 'already_sent';
  return 'none';
}

/** User ids with usage still to report. Caller holds `billing_meter`. */
export async function listMeterUsers(tx: Tx, limit: number): Promise<string[]> {
  const res = await tx.execute<{ user_id: string }>(
    sql`SELECT user_id FROM app_billing_meter_users(${limit}::int)`,
  );
  return res.rows.map((r) => r.user_id);
}

export interface PendingUsage {
  readonly id: string;
  readonly meter: string;
  readonly quantity: number;
  readonly createdAt: Date;
}

/** The user's pending rows, oldest first. Caller holds `billing_sync` for the user. */
export async function loadPendingUsage(
  tx: Tx,
  userId: string,
  limit: number,
): Promise<PendingUsage[]> {
  const res = await tx.execute<{ id: string; meter: string; quantity: string; created_at: string }>(
    sql`SELECT id, meter, quantity::text, created_at::text FROM usage_ledger
         WHERE user_id = ${userId} AND meter_state = 'pending'
         ORDER BY created_at, id LIMIT ${limit}`,
  );
  return res.rows.map((r) => ({
    id: r.id,
    meter: r.meter,
    quantity: Number(r.quantity),
    createdAt: new Date(r.created_at),
  }));
}

/** Move pending rows to a final state. Caller holds `billing_sync` for the user. */
export async function markUsage(
  tx: Tx,
  userId: string,
  ids: readonly string[],
  state: 'sent' | 'local' | 'expired',
  at: Date,
): Promise<void> {
  if (ids.length === 0) return;
  const list = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  await tx.execute(sql`
    UPDATE usage_ledger
       SET meter_state = ${state},
           meter_sent_at = CASE WHEN ${state} = 'sent' THEN ${at.toISOString()}::timestamptz END
     WHERE user_id = ${userId} AND meter_state = 'pending' AND id IN (${list})`);
}

/**
 * A re-submit of an application whose usage Stripe already has, after an undo flagged that usage
 * for a manual credit: the submit is real again, so the open credit is cancelled (audited) and
 * support does not refund it. Returns true when a credit was cancelled.
 */
export async function cancelOpenUsageCredit(
  tx: Tx,
  a: { userId: string; applicationId: string; actor: string; traceId: string | null },
): Promise<boolean> {
  const res = await tx.execute(sql`
    INSERT INTO audit_events (user_id, actor, action, target_type, target_id, reason, trace_id)
    SELECT ${a.userId}, ${a.actor}, 'billing.usage_credit_cancelled', 'application',
           ${a.applicationId}, 'policy', ${a.traceId}
     WHERE EXISTS (
       SELECT 1 FROM usage_ledger
        WHERE user_id = ${a.userId} AND meter = 'applications_submitted'
          AND source_id = ${a.applicationId} AND meter_state = 'sent')
       AND (SELECT count(*) FROM audit_events
             WHERE user_id = ${a.userId} AND target_type = 'application'
               AND target_id = ${a.applicationId}
               AND action = 'billing.usage_credit_needed')
         > (SELECT count(*) FROM audit_events
             WHERE user_id = ${a.userId} AND target_type = 'application'
               AND target_id = ${a.applicationId}
               AND action = 'billing.usage_credit_cancelled')`);
  return (res.rowCount ?? 0) > 0;
}
