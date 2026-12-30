import { describe, expect, it } from 'vitest';
import {
  BILLING_FAILURE_TEXT,
  asBillingStepUp,
  isStripeUrl,
  limitRows,
  needsAttention,
  periodSentence,
  statusLabel,
} from './billing-view.js';

const view = (over: object = {}) => ({
  plan: 'pro' as const,
  catalogVersion: 1,
  entitlements: { dailyCap: 10, weeklyCap: 50, voiceMinutesMonth: 120, agentDraftsWeek: 20 },
  subscription: {
    status: 'active',
    periodEnd: '2027-01-19T00:00:00.000Z',
    cancelAtPeriodEnd: false,
  },
  purchaseLinks: { ios: true, android: true },
  ...over,
});

describe('billing view', () => {
  it('lists every limit the plan grants', () => {
    expect(limitRows(view()).map((r) => r.label)).toEqual([
      'Applications a day',
      'Applications a week',
      'Voice practice a month',
      'Agent drafts a week',
    ]);
    expect(limitRows(view())[2]?.value).toBe('120 minutes');
  });

  it('says when the plan renews or ends', () => {
    expect(periodSentence(view())).toMatch(/renews on/);
    expect(
      periodSentence(
        view({
          subscription: {
            status: 'active',
            periodEnd: '2027-01-19T00:00:00.000Z',
            cancelAtPeriodEnd: true,
          },
        }),
      ),
    ).toMatch(/will not renew/);
    expect(periodSentence(view({ plan: 'free', subscription: null }))).toBeNull();
  });

  it('flags failed payments and labels known statuses', () => {
    expect(needsAttention('past_due')).toBe(true);
    expect(needsAttention('active')).toBe(false);
    expect(statusLabel('trialing')).toBe('In trial');
    expect(statusLabel('something_new')).toBe('See billing portal');
  });

  it('only follows Stripe-hosted https URLs', () => {
    expect(isStripeUrl('https://checkout.stripe.com/c/pay/cs_test')).toBe(true);
    expect(isStripeUrl('https://billing.stripe.com/p/session/x')).toBe(true);
    expect(isStripeUrl('http://checkout.stripe.com/c')).toBe(false);
    expect(isStripeUrl('https://checkout.stripe.com.evil.test/c')).toBe(false);
    expect(isStripeUrl('https://evil.test/checkout.stripe.com')).toBe(false);
    expect(isStripeUrl('javascript:alert(1)')).toBe(false);
    expect(isStripeUrl('not a url')).toBe(false);
  });

  it('accepts only the known step-up action and has wording for each failure', () => {
    expect(asBillingStepUp('portal')).toBe('portal');
    expect(asBillingStepUp('x')).toBeUndefined();
    expect(Object.keys(BILLING_FAILURE_TEXT)).toHaveLength(7);
  });
});
