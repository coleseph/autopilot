/**
 * Billing view (T-508 section 7). Everything comes from the entitlements and subscriptions rows
 * that only the billing worker writes; a user with no row is on the free plan.
 */
import { AppError } from '@autopilot/contracts';
import { loadEntitlements, loadGrantingSubscription, type Tx } from '@autopilot/db';
import type { UserTx } from '../deps';
import type { BillingService } from './types';
import type { StripeWebhookReceiver } from './webhook';

const db = (tx: UserTx): Tx => tx as Tx;

export function createBillingService(
  opts: { readonly webhook?: StripeWebhookReceiver } = {},
): BillingService {
  return {
    async receiveStripeEvent(rawBody, signature) {
      // Fail closed: without configured secrets every event is refused (and Stripe retries).
      if (opts.webhook === undefined) throw new AppError('internal', 'Billing is not configured');
      await opts.webhook(rawBody, signature);
    },
    async get(tx, userId) {
      const t = db(tx);
      const e = await loadEntitlements(t, userId);
      const sub = await loadGrantingSubscription(t, userId, e.stripeSubscriptionId);
      return {
        plan: e.planKey,
        catalogVersion: e.catalogVersion,
        entitlements: {
          dailyCap: e.dailyCap,
          weeklyCap: e.weeklyCap,
          voiceMinutesMonth: e.voiceMinutesMonth,
          agentDraftsWeek: e.agentDraftsWeek,
        },
        subscription:
          sub === null
            ? null
            : {
                status: sub.status,
                periodEnd: sub.periodEnd === null ? null : sub.periodEnd.toISOString(),
                cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
              },
      };
    },
  };
}
