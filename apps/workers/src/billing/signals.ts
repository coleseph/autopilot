/**
 * T-803 (audit 2 F-28): what the nightly billing jobs report when something is off. The reconcile
 * job counts accounts whose last billing sync is stale and accounts with more than one Stripe
 * customer; the meter job counts usage rows that expired unsent. Each used to be an optional hook
 * the worker composition never supplied, so the signal was computed and dropped. Now each is one
 * warning line and one counter. Counts only: no user, customer or account id is logged or recorded.
 */
import { defineCounter, type Logger } from '@autopilot/observability';

export const billingStaleAccounts = defineCounter({
  name: 'billing.stale_accounts',
  description: 'Accounts whose last billing sync is older than the reconcile threshold',
  unit: '1',
  attributes: [],
});

export const billingDuplicateCustomers = defineCounter({
  name: 'billing.duplicate_customers',
  description: 'Accounts owning more than one Stripe customer',
  unit: '1',
  attributes: [],
});

export const billingUsageExpired = defineCounter({
  name: 'billing.usage_expired',
  description: 'Usage rows that expired before they could be reported to Stripe',
  unit: '1',
  attributes: [],
});

export interface BillingSignalHooks {
  readonly onStale: (count: number) => void;
  readonly onDuplicateCustomers: (count: number) => void;
  readonly onExpired: (count: number) => void;
}

export function billingSignalHooks(log: Logger): BillingSignalHooks {
  return {
    onStale: (count) => {
      billingStaleAccounts.add(count, {});
      log.warn('billing.stale_accounts', { event: 'billing.reconcile.stale', count });
    },
    onDuplicateCustomers: (count) => {
      billingDuplicateCustomers.add(count, {});
      log.warn('billing.duplicate_customers', { event: 'billing.reconcile.duplicates', count });
    },
    onExpired: (count) => {
      billingUsageExpired.add(count, {});
      log.warn('billing.usage_expired', { event: 'billing.meter.expired', count });
    },
  };
}
