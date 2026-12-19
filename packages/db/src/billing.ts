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

/**
 * Whether another user holds an active subscription on this card (S1, AB-06), through the
 * app_card_active_elsewhere() definer function: yes or no, no rows. Caller holds `billing_sync`.
 */
export async function cardActiveElsewhere(
  tx: Tx,
  fingerprintHmac: Uint8Array,
  userId: string,
): Promise<boolean> {
  const res = await tx.execute<{ found: boolean }>(
    sql`SELECT app_card_active_elsewhere(${Buffer.from(fingerprintHmac)}, ${userId}) AS found`,
  );
  return res.rows[0]?.found === true;
}
