/**
 * Account deletion, Stripe side (T-508 carry-over, T-210 section 3.2). Runs before the database
 * delete, while billing_customers still maps the user to a customer: every subscription that has
 * not ended is canceled now, so a deleted account is never charged again.
 *
 * Idempotent: Stripe keys each cancel by subscription, an already canceled one counts as done, and
 * a user with no customer has nothing to do. The customer itself is kept in Stripe, because its
 * invoices are financial records we must retain.
 */
import { randomUUID } from 'node:crypto';
import type { StripePort } from '@autopilot/billing';
import { loadBillingCustomerId, type DataAccess } from '@autopilot/db';
import { currentTraceId } from '@autopilot/observability';
import type { ExternalDeletionHook } from '../privacy/hooks.js';

const ENDED = new Set(['canceled', 'incomplete_expired']);

export interface StripeDeletionHookDeps {
  readonly data: Pick<DataAccess, 'withSystemTx'>;
  readonly stripe: Pick<StripePort, 'listSubscriptions' | 'cancelSubscription'>;
}

export function stripeDeletionHook(deps: StripeDeletionHookDeps): ExternalDeletionHook {
  return {
    name: 'stripe.cancel',
    async run(userId) {
      const customerId = await deps.data.withSystemTx(
        {
          scope: 'billing_sync',
          userId,
          reason: 'cancel Stripe subscriptions before account deletion',
          traceId: currentTraceId() ?? randomUUID(),
        },
        (tx) => loadBillingCustomerId(tx, userId),
      );
      if (customerId === null) return;
      // No transaction is open across these calls; a failure throws and the deletion retries.
      const subs = await deps.stripe.listSubscriptions(customerId);
      for (const s of subs) {
        if (ENDED.has(s.status)) continue;
        await deps.stripe.cancelSubscription(s.id, `autopilot:delete:cancel:${s.id}`);
      }
    },
  };
}
