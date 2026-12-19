import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { HARD_DAILY_CEILING, HARD_WEEKLY_CEILING } from '../profiles/limits.js';
import {
  duplicateDecision,
  entitlementsFor,
  FREE_ENTITLEMENTS,
  PLAN_CATALOG,
  PLAN_KEYS,
  planEntitlements,
  planForLookupKey,
  STRIPE_SUBSCRIPTION_STATUSES,
  type SubscriptionState,
} from './index.js';

const NOW = new Date('2026-12-19T12:00:00Z');
const DAY = 86_400_000;
const sub = (o: Partial<SubscriptionState> = {}): SubscriptionState => ({
  stripeSubscriptionId: 'sub_1',
  status: 'active',
  priceLookupKey: 'autopilot_pro_monthly',
  periodEnd: new Date(NOW.getTime() + 10 * DAY),
  blockedReason: null,
  ...o,
});

describe('plan catalog', () => {
  it('never exceeds the hard ceilings', () => {
    for (const k of PLAN_KEYS) {
      const e = planEntitlements(k);
      expect(e.dailyCap).toBeLessThanOrEqual(HARD_DAILY_CEILING);
      expect(e.weeklyCap).toBeLessThanOrEqual(HARD_WEEKLY_CEILING);
      expect(e.dailyCap).toBeGreaterThan(0);
    }
  });

  it('pins the catalog numbers to its version (bump version when they change)', () => {
    expect({ version: PLAN_CATALOG.version, plans: PLAN_CATALOG.plans }).toMatchInlineSnapshot(`
      {
        "plans": {
          "free": {
            "agentDraftsWeek": 3,
            "dailyCap": 3,
            "voiceMinutesMonth": 20,
            "weeklyCap": 10,
          },
          "pro": {
            "agentDraftsWeek": 20,
            "dailyCap": 25,
            "voiceMinutesMonth": 300,
            "weeklyCap": 100,
          },
        },
        "version": 1,
      }
    `);
  });

  it('maps only known lookup keys, ignoring inherited properties', () => {
    expect(planForLookupKey('autopilot_pro_monthly')).toBe('pro');
    expect(planForLookupKey('autopilot_pro_yearly')).toBeNull();
    expect(planForLookupKey('constructor')).toBeNull();
    expect(planForLookupKey('__proto__')).toBeNull();
    expect(planForLookupKey(null)).toBeNull();
  });
});

describe('entitlementsFor', () => {
  it('gives free with no subscriptions', () => {
    expect(entitlementsFor([], NOW)).toEqual(FREE_ENTITLEMENTS);
    expect(FREE_ENTITLEMENTS.stripeSubscriptionId).toBeNull();
  });

  it.each(STRIPE_SUBSCRIPTION_STATUSES.map((s) => [s]))('status %s', (status) => {
    const e = entitlementsFor([sub({ status })], NOW);
    const grants = status === 'active' || status === 'trialing' || status === 'past_due';
    expect(e.planKey).toBe(grants ? 'pro' : 'free');
  });

  it('keeps past_due only within the grace period', () => {
    const ended = (days: number) =>
      sub({ status: 'past_due', periodEnd: new Date(NOW.getTime() - days * DAY) });
    expect(entitlementsFor([ended(2)], NOW).planKey).toBe('pro');
    expect(entitlementsFor([ended(4)], NOW).planKey).toBe('free');
    expect(entitlementsFor([sub({ status: 'past_due', periodEnd: null })], NOW).planKey).toBe(
      'free',
    );
  });

  it('fails closed on a blocked subscription, an unknown price or an unknown status', () => {
    expect(entitlementsFor([sub({ blockedReason: 'duplicate_payment_method' })], NOW)).toEqual(
      FREE_ENTITLEMENTS,
    );
    expect(entitlementsFor([sub({ priceLookupKey: 'mystery' })], NOW)).toEqual(FREE_ENTITLEMENTS);
    expect(entitlementsFor([sub({ priceLookupKey: null })], NOW)).toEqual(FREE_ENTITLEMENTS);
    expect(entitlementsFor([sub({ status: 'ACTIVE' })], NOW)).toEqual(FREE_ENTITLEMENTS);
  });

  it('picks a granting subscription over a canceled one, deterministically', () => {
    const e = entitlementsFor(
      [
        sub({ stripeSubscriptionId: 'sub_b', status: 'canceled' }),
        sub({ stripeSubscriptionId: 'sub_c' }),
        sub({ stripeSubscriptionId: 'sub_a' }),
      ],
      NOW,
    );
    expect(e.planKey).toBe('pro');
    expect(e.stripeSubscriptionId).toBe('sub_a');
  });

  it('property: any state set stays within the ceilings and is order-independent', async () => {
    const state = fc.record({
      stripeSubscriptionId: fc.stringMatching(/^sub_[a-z0-9]{1,6}$/),
      status: fc.oneof(fc.constantFrom(...STRIPE_SUBSCRIPTION_STATUSES), fc.string()),
      priceLookupKey: fc.option(fc.oneof(fc.constant('autopilot_pro_monthly'), fc.string()), {
        nil: null,
      }),
      periodEnd: fc.option(
        fc.date({
          min: new Date(NOW.getTime() - 30 * DAY),
          max: new Date(NOW.getTime() + 30 * DAY),
          noInvalidDate: true,
        }),
        { nil: null },
      ),
      blockedReason: fc.option(fc.constant('duplicate_payment_method'), { nil: null }),
    });
    await fc.assert(
      fc.property(fc.array(state, { maxLength: 6 }), async (states) => {
        const e = entitlementsFor(states, NOW);
        expect(e.dailyCap).toBeLessThanOrEqual(HARD_DAILY_CEILING);
        expect(e.weeklyCap).toBeLessThanOrEqual(HARD_WEEKLY_CEILING);
        expect(entitlementsFor([...states].reverse(), NOW)).toEqual(e);
        if (
          !states.some(
            (s) => s.blockedReason === null && s.priceLookupKey === 'autopilot_pro_monthly',
          )
        )
          expect(e).toEqual(FREE_ENTITLEMENTS);
        await Promise.resolve();
      }),
    );
  });
});

describe('duplicateDecision', () => {
  it('blocks a card another user holds, allows the same user and cardless subs', () => {
    expect(
      duplicateDecision({ userId: 'u1', fingerprintHmac: 'h', activeHolders: ['u2'] }),
    ).toEqual({
      ok: false,
      reason: 'duplicate_payment_method',
    });
    expect(
      duplicateDecision({ userId: 'u1', fingerprintHmac: 'h', activeHolders: ['u1'] }).ok,
    ).toBe(true);
    expect(duplicateDecision({ userId: 'u1', fingerprintHmac: 'h', activeHolders: [] }).ok).toBe(
      true,
    );
    expect(
      duplicateDecision({ userId: 'u1', fingerprintHmac: null, activeHolders: ['u2'] }).ok,
    ).toBe(true);
  });
});
