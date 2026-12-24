/**
 * `billing.sync` workflow (T-508 part 2b, docs/design/T-508.md section 5): recompute one user's
 * plan from what Stripe says now, never from a webhook payload.
 *
 * 1. `sync` step: look up the user's Stripe customer, list every subscription from Stripe (outside
 *    any transaction), then in one `billing_sync` transaction claim each card (S1, AB-06), compute
 *    entitlements with the pure `entitlementsFor`, save them, audit a plan change, and raise the
 *    block notice for a new duplicate. Every run reads current Stripe state, so event order and
 *    replays do not matter.
 * 2. `block` step: cancel (prorated) and refund each blocked subscription that Stripe still has
 *    live, with Stripe idempotency keys per subscription, so a retried step charges and refunds
 *    nothing twice. The cancellation webhook then runs another sync, which stores the final state.
 *
 * Steps return counts only: DBOS checkpoints hold no Stripe ids or fingerprints (TM-DB-06).
 */
import { createHash } from 'node:crypto';
import { StripeEventIdSchema } from '@autopilot/contracts';
import {
  entitlementsFor,
  grantsPlan,
  planForLookupKey,
  type SubscriptionState,
} from '@autopilot/core';
import {
  fingerprintHashes,
  type FingerprintKey,
  type StripePort,
  type StripeSubscriptionSnapshot,
} from '@autopilot/billing';
import {
  claimPaymentFingerprint,
  enqueueOutbox,
  loadBillingCustomerId,
  releasePaymentFingerprints,
  saveBillingState,
  type DataAccess,
  type FingerprintOutcome,
  type Tx,
} from '@autopilot/db';
import { currentOrigin, currentTraceId, writeAudit } from '@autopilot/observability';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { defineWorkflow } from '../workflows/define.js';
import { step } from '../workflows/steps.js';

export const BillingSyncInput = z
  .object({
    userId: z.uuid(),
    /** The verified event that asked for this run; null for a reconcile run. */
    stripeEventId: StripeEventIdSchema.nullable(),
  })
  .strict();
export type BillingSyncInput = z.infer<typeof BillingSyncInput>;

export interface BillingSyncDeps {
  readonly data: DataAccess;
  readonly stripe: StripePort;
  /**
   * Every retained K_billing (secret `stripe-billing-hmac-key`), each at least 32 bytes. The
   * highest version hashes new rows; all of them are checked for duplicates.
   */
  readonly fingerprintKeys: readonly FingerprintKey[];
  readonly now?: () => Date;
}

export type BillingSyncOutcome =
  | { readonly kind: 'no_customer' }
  | {
      readonly kind: 'synced';
      readonly subscriptions: number;
      readonly planChanged: boolean;
      readonly newlyBlocked: number;
      readonly cancelled: number;
    };

/** Stripe statuses after which nothing is left to cancel or refund. */
const ENDED = new Set(['canceled', 'incomplete_expired']);

const ACTOR = 'system:billing_sync';

async function blockedIds(tx: Tx, userId: string): Promise<Map<string, string>> {
  const res = await tx.execute<{ stripe_subscription_id: string; blocked_reason: string }>(sql`
    SELECT stripe_subscription_id, blocked_reason FROM subscriptions
     WHERE user_id = ${userId} AND blocked_reason IS NOT NULL
       AND stripe_subscription_id IS NOT NULL`);
  return new Map(res.rows.map((r) => [r.stripe_subscription_id, r.blocked_reason]));
}

export function registerBillingSync(deps: BillingSyncDeps, variant?: string) {
  const now = deps.now ?? (() => new Date());
  const sys = <T>(input: BillingSyncInput, name: string, fn: (tx: Tx) => Promise<T>) =>
    deps.data.withSystemTx(
      {
        scope: 'billing_sync',
        userId: input.userId,
        reason: `workflow ${DBOS.workflowID ?? ''} billing_sync.${name}`.trim(),
        traceId: currentTraceId() ?? `wf:${DBOS.workflowID ?? 'none'}`,
      },
      fn,
    );

  const saveState = (
    input: BillingSyncInput,
    customerId: string,
    subs: readonly StripeSubscriptionSnapshot[],
  ) =>
    sys(input, 'save', (tx) =>
      saveSyncedState(tx, { ...input, customerId, subs, at: now(), keys: deps.fingerprintKeys }),
    );

  /** Step 1. Counts only. */
  const sync = (input: BillingSyncInput) =>
    step('sync', async () => {
      const customerId = await sys(input, 'lookup', (tx) =>
        loadBillingCustomerId(tx, input.userId),
      );
      if (customerId === null) return { kind: 'no_customer' as const };
      // Network I/O outside any transaction (design section 2).
      const subs = await deps.stripe.listSubscriptions(customerId);
      const saved = await saveState(input, customerId, subs);
      return { kind: 'synced' as const, subscriptions: subs.length, ...saved };
    });

  /**
   * Step 2. Cancel, then refund, every blocked subscription Stripe still has live. It re-reads the
   * list from Stripe so a retry sees what an earlier attempt already did.
   */
  const block = (input: BillingSyncInput) =>
    step(
      'block',
      async () => {
        const customerId = await sys(input, 'block.lookup', (tx) =>
          loadBillingCustomerId(tx, input.userId),
        );
        if (customerId === null) return 0;
        const blocked = await sys(input, 'block.load', (tx) => blockedIds(tx, input.userId));
        const subs = await deps.stripe.listSubscriptions(customerId);
        let cancelled = 0;
        for (const s of subs) {
          if (!blocked.has(s.id) || ENDED.has(s.status)) continue;
          // Keys name the subscription, not the run: a later sync never cancels or refunds again.
          await deps.stripe.cancelSubscription(s.id, `autopilot:block:cancel:${s.id}`);
          await deps.stripe.refundLatestInvoice(s.id, `autopilot:block:refund:${s.id}`);
          cancelled += 1;
        }
        return cancelled;
      },
      { retry: { maxAttempts: 8 } },
    );

  return defineWorkflow(
    `billing.sync${variant ?? ''}`,
    BillingSyncInput,
    async (input): Promise<BillingSyncOutcome> => {
      const synced = await sync(input);
      if (synced.kind === 'no_customer') return synced;
      const cancelled = synced.liveBlocked > 0 ? await block(input) : 0;
      return {
        kind: 'synced',
        subscriptions: synced.subscriptions,
        planChanged: synced.planChanged,
        newlyBlocked: synced.newlyBlocked,
        cancelled,
      };
    },
  );
}

interface SyncRun extends BillingSyncInput {
  readonly customerId: string;
  readonly subs: readonly StripeSubscriptionSnapshot[];
  readonly at: Date;
  readonly keys: readonly FingerprintKey[];
}

/** Claims cards for the granting subscriptions; returns each one's outcome. */
async function claimCards(
  tx: Tx,
  run: SyncRun,
  alreadyBlocked: ReadonlyMap<string, string>,
): Promise<Map<string, FingerprintOutcome>> {
  const outcomes = new Map<string, FingerprintOutcome>();
  for (const s of run.subs) {
    if (s.cardFingerprint === null) continue;
    const wantsActive =
      !alreadyBlocked.has(s.id) &&
      planForLookupKey(s.priceLookupKey) !== null &&
      grantsPlan({ ...stateOf(s), blockedReason: null }, run.at);
    outcomes.set(
      s.id,
      await claimPaymentFingerprint(tx, run.userId, {
        stripeSubscriptionId: s.id,
        hashes: fingerprintHashes(run.keys, s.cardFingerprint),
        wantsActive,
      }),
    );
  }
  await releasePaymentFingerprints(
    tx,
    run.userId,
    [...outcomes].filter(([, o]) => o === 'active').map(([id]) => id),
  );
  return outcomes;
}

/** One `billing_sync` transaction: cards, entitlements, audit, notice. Returns counts only. */
async function saveSyncedState(tx: Tx, run: SyncRun) {
  const alreadyBlocked = await blockedIds(tx, run.userId);
  const outcomes = await claimCards(tx, run, alreadyBlocked);
  const newlyBlocked = run.subs.filter(
    (s) => outcomes.get(s.id) === 'duplicate' && !alreadyBlocked.has(s.id),
  );
  const states = run.subs.map((s) => ({
    ...stateOf(s),
    stripeCustomerId: run.customerId,
    cancelAtPeriodEnd: s.cancelAtPeriodEnd,
    blockedReason:
      alreadyBlocked.get(s.id) ??
      (outcomes.get(s.id) === 'duplicate' ? 'duplicate_payment_method' : null),
  }));
  const entitlements = entitlementsFor(states, run.at);
  const { previousPlan } = await saveBillingState(tx, run.userId, {
    subscriptions: states,
    entitlements,
    now: run.at,
  });
  const planChanged = previousPlan !== entitlements.planKey;
  if (planChanged) {
    await writeAudit(tx, {
      userId: run.userId,
      actor: ACTOR,
      action: 'billing.entitlements_changed',
      target: { type: 'user', id: run.userId },
    });
  }
  for (const s of newlyBlocked) {
    await writeAudit(tx, {
      userId: run.userId,
      actor: ACTOR,
      action: 'billing.duplicate_blocked',
      target: { type: 'user', id: run.userId },
      reason: 'policy',
    });
    // One notice per blocked subscription, however many syncs see it. The key holds a digest, not
    // the Stripe id (S2), since outbox keys are not classified as S2.
    await enqueueOutbox(tx, {
      userId: run.userId,
      topic: 'notify.billing_blocked',
      payload: { userId: run.userId },
      trace: currentOrigin(),
      idempotencyKey: `billing_blocked:${createHash('sha256').update(s.id).digest('hex').slice(0, 32)}`,
    });
  }
  if (run.stripeEventId !== null) {
    await tx.execute(sql`
      UPDATE stripe_webhook_events SET processed_at = ${run.at.toISOString()}
       WHERE stripe_event_id = ${run.stripeEventId} AND processed_at IS NULL`);
  }
  const live = states.filter((s) => s.blockedReason !== null && !ENDED.has(s.status));
  return { planChanged, newlyBlocked: newlyBlocked.length, liveBlocked: live.length };
}

function stateOf(s: StripeSubscriptionSnapshot): Omit<SubscriptionState, 'blockedReason'> {
  return {
    stripeSubscriptionId: s.id,
    status: s.status,
    priceLookupKey: s.priceLookupKey,
    periodEnd: s.periodEnd,
  };
}
