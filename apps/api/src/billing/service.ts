/**
 * Billing view (T-508 section 7). Everything comes from the entitlements and subscriptions rows
 * that only the billing worker writes; a user with no row is on the free plan.
 */
import { loadEntitlements, loadGrantingSubscription, type Tx } from '@autopilot/db';
import type { UserTx } from '../deps';
import type { BillingService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

export function createBillingService(): BillingService {
  return {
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
