import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { HARD_DAILY_CEILING, HARD_WEEKLY_CEILING } from '../profiles/limits.js';
import { CATALOG_VERSION, PLAN_CATALOG, PLAN_KEYS, planForLookupKey } from './catalog.js';
import {
  PAST_DUE_GRACE_MS,
  entitlementsFor,
  freeEntitlements,
  unknownPriceKeys,
  type SubscriptionState,
} from './entitlements.js';
import { duplicateDecision } from './fingerprint.js';

const NOW = new Date('2026-12-19T12:00:00Z');
const PRO = 'autopilot_pro_monthly';
const sub = (over: Partial<SubscriptionState> = {}): SubscriptionState => ({
  stripeStatus: 'active',
  priceLookupKey: PRO,
  periodEnd: new Date(NOW.getTime() + 10 * 86_400_000),
  blocked: false,
  ...over,
});

describe('entitlementsFor', () => {
  it('is free with no subscription', () => {
    expect(entitlementsFor([], NOW)).toEqual(freeEntitlements());
    expect(freeEntitlements().source).toBe('free_default');
  });

  const statuses = [
    'active',
    'trialing',
    'past_due',
    'canceled',
    'unpaid',
    'incomplete',
    'incomplete_expired',
    'paused',
    'garbage',
  ];
  for (const status of statuses) {
    for (const blocked of [false, true]) {
      for (const key of [PRO, 'autopilot_enterprise', null]) {
        it(`${status} blocked=${String(blocked)} key=${String(key)}`, () => {
          const e = entitlementsFor(
            [sub({ stripeStatus: status, blocked, priceLookupKey: key })],
            NOW,
          );
          const paid =
            (status === 'active' || status === 'trialing' || status === 'past_due') &&
            !blocked &&
            key === PRO;
          expect(e.planKey).toBe(paid ? 'pro' : 'free');
          expect(e.source).toBe(paid ? 'stripe' : 'free_default');
        });
      }
    }
  }

  it('keeps a past_due plan only through the grace period', () => {
    const end = new Date(NOW.getTime() - PAST_DUE_GRACE_MS + 1000);
    expect(entitlementsFor([sub({ stripeStatus: 'past_due', periodEnd: end })], NOW).planKey).toBe(
      'pro',
    );
    const over = new Date(NOW.getTime() - PAST_DUE_GRACE_MS - 1000);
    expect(entitlementsFor([sub({ stripeStatus: 'past_due', periodEnd: over })], NOW).planKey).toBe(
      'free',
    );
    expect(entitlementsFor([sub({ stripeStatus: 'past_due', periodEnd: null })], NOW).planKey).toBe(
      'free',
    );
  });

  it('takes the best plan among several subscriptions and ignores a blocked one', () => {
    const subs = [sub({ stripeStatus: 'canceled' }), sub({ blocked: true }), sub()];
    expect(entitlementsFor(subs, NOW).planKey).toBe('pro');
    expect(entitlementsFor([sub({ blocked: true })], NOW).planKey).toBe('free');
  });

  it('reports unknown lookup keys on current subscriptions for an alert', () => {
    expect(
      unknownPriceKeys(
        [
          sub({ priceLookupKey: 'mystery' }),
          sub(),
          sub({ stripeStatus: 'canceled', priceLookupKey: 'old' }),
        ],
        NOW,
      ),
    ).toEqual(['mystery']);
    expect(unknownPriceKeys([sub({ priceLookupKey: null })], NOW)).toEqual(['(none)']);
  });

  it('never exceeds the hard ceilings, for any plan or input', async () => {
    for (const plan of PLAN_KEYS) {
      expect(PLAN_CATALOG.plans[plan].dailyCap).toBeLessThanOrEqual(HARD_DAILY_CEILING);
      expect(PLAN_CATALOG.plans[plan].weeklyCap).toBeLessThanOrEqual(HARD_WEEKLY_CEILING);
    }
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            stripeStatus: fc.string(),
            priceLookupKey: fc.option(fc.oneof(fc.constant(PRO), fc.string()), { nil: null }),
            periodEnd: fc.option(fc.date({ noInvalidDate: true }), { nil: null }),
            blocked: fc.boolean(),
          }),
          { maxLength: 6 },
        ),
        (subs) => {
          const e = entitlementsFor(subs, NOW);
          return (
            e.dailyCap <= HARD_DAILY_CEILING &&
            e.weeklyCap <= HARD_WEEKLY_CEILING &&
            e.dailyCap <= e.weeklyCap &&
            e.planKey === (e.source === 'stripe' ? 'pro' : 'free')
          );
        },
      ),
    );
  });

  it('is deterministic for the same input', () => {
    expect(entitlementsFor([sub()], NOW)).toEqual(entitlementsFor([sub()], NOW));
  });
});

describe('catalog', () => {
  it('maps only known lookup keys and never prototype properties', () => {
    expect(planForLookupKey(PRO)).toBe('pro');
    expect(planForLookupKey('constructor')).toBeNull();
    expect(planForLookupKey('__proto__')).toBeNull();
    expect(planForLookupKey(null)).toBeNull();
  });

  it('bumps the catalog version whenever a plan number changes (snapshot)', () => {
    // If this fails you changed a plan limit: bump CATALOG_VERSION and update the snapshot together.
    expect({
      version: CATALOG_VERSION,
      plans: PLAN_CATALOG.plans,
      keys: PLAN_CATALOG.priceLookupKeys,
    }).toEqual({
      version: 1,
      plans: {
        free: { dailyCap: 3, weeklyCap: 10, voiceMinutesMonth: 20, agentDraftsWeek: 3 },
        pro: { dailyCap: 25, weeklyCap: 100, voiceMinutesMonth: 300, agentDraftsWeek: 20 },
      },
      keys: { autopilot_pro_monthly: 'pro' },
    });
  });
});

describe('duplicateDecision', () => {
  it('blocks only a known card that already pays for another account', () => {
    expect(duplicateDecision({ fingerprintHmac: 'h', activeElsewhere: true })).toBe('block');
    expect(duplicateDecision({ fingerprintHmac: 'h', activeElsewhere: false })).toBe('allow');
    expect(duplicateDecision({ fingerprintHmac: null, activeElsewhere: true })).toBe('allow');
  });
});
