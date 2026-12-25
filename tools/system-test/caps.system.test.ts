/**
 * T-810 journey 3: the application caps. A free-plan user starts applications until the plan's
 * daily cap refuses the next one. A paid plan lifts the daily cap, and a billing block (a card that
 * already pays for another account) takes it away again. On a later day the user's own weekly cap
 * refuses it, until the user clears that cap.
 *
 * Caps act where an application is reserved, at queue.accept (docs/design/T-202.md section 5,
 * AB-01): the refusal is a 429 whose detail names the cap and the limits version, no application
 * is created, so no draft starts, and the queue reports nothing left. Earlier days are played by
 * backdating the earlier applications' `created_at`, the anchor the counter reads, never their
 * state. Every other step goes through the API.
 *
 * The billing state is written with the billing sync's own repo function (saveBillingState, on the
 * worker login under the billing_sync scope), since Stripe is not in the system stack; the
 * duplicate-card detection itself is covered by the billing integration tests.
 *
 * Proves: T-311 AC 1 and AB-01 at the system level (the cap holds across the real processes), T-508
 * AC 3 (plan limits come from the worker-written entitlements, not the request) and AB-06 (a
 * blocked subscription grants nothing). Mutation
 * recorded in the PR: letting capDecision pass at zero left fails step 2.
 */
import { ApiError } from '../../packages/contracts/src/index.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PLAN_CATALOG } from '../../packages/core/src/billing/catalog.js';
import { entitlementsFor } from '../../packages/core/src/billing/entitlements.js';
import { SYSTEM_DEFAULTS } from '../../packages/core/src/profiles/limits.js';
import { saveBillingState, type SyncedSubscription } from '../../packages/db/src/billing.js';
import { bootSystem, haveDatabase, type System } from './harness.js';
import type { Api } from './session.js';
import { onboard, postJobs, queued, type Onboarded } from './steps/user.js';
import { waitFor } from './wait.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const run = describe.runIf(haveDatabase());

const FREE = PLAN_CATALOG.plans.free;

/** One posting per company and board, so the company cooldown and board limit never decide. */
/**
 * The free day's worth and one more. Few on purpose: the scripted reranker lowers fit by 0.02 per
 * place, so a longer list pushes the last postings under the profile's threshold.
 */
const COMPANIES = ['Acme', 'Globex', 'Hooli', 'Umbrella'];
const USED = FREE.dailyCap + 1;
const PRO = PLAN_CATALOG.plans.pro;

/** The error a call fails with; throws if it succeeds. */
async function refusal(call: Promise<unknown>): Promise<ApiError> {
  try {
    await call;
  } catch (err) {
    if (err instanceof ApiError) return err;
    throw err;
  }
  throw new Error('the call succeeded');
}

run('journey 3: application caps (T-810)', () => {
  let sys: System | undefined;
  let api: Api | undefined;
  let on: Onboarded | undefined;
  /** Match ids in queue order: the first FREE.dailyCap are accepted; every cap refuses LAST. */
  const order: string[] = [];
  const at = (i: number) => order[i] ?? '';
  const LAST = FREE.dailyCap;
  const accepted: string[] = [];

  const ready = () => {
    if (sys === undefined || api === undefined || on === undefined)
      throw new Error('earlier steps did not run');
    return { s: sys, api, on };
  };
  const applications = async (s: System, profileId: string) =>
    (
      await s.pool.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM applications WHERE profile_id = $1',
        [profileId],
      )
    ).rows[0]?.n ?? 0;

  beforeAll(async () => {
    sys = await bootSystem();
  }, 420_000);
  afterEach((t) => {
    if (t.task.result?.state === 'fail') sys?.dump();
  });
  afterAll(async () => {
    await sys?.finish();
  }, 60_000);

  it('1. a free-plan user onboards and gets one match per company', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const s = sys;
    // Postings first: matching runs at most once an hour per profile for new jobs (T-705), so all
    // of them must be enriched before the profile's first run sees them.
    for (const [i, company] of COMPANIES.entries())
      await postJobs(s.fixtures, s.pool, {
        board: `caps${String(i)}`,
        company,
        jobs: [{ id: String(7300001 + i), title: 'Senior Software Engineer' }],
      });
    await waitFor('every posting enriched', {
      pool: s.pool,
      timeoutMs: 150_000,
      probe: async () => {
        const r = await s.pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM jobs WHERE enrich_status = 'done'`,
        );
        const n = r.rows[0]?.n ?? 0;
        return { done: n >= COMPANIES.length, seen: `${String(n)} enriched` };
      },
    });
    api = (await s.signInAs('casey.caps@autopilot.test')).api;
    on = await onboard(api, s.pool, { first: 'Casey' });
    const q = await queued(api, s.pool, on.profileId, USED);
    for (const item of q.items.slice(0, USED)) order.push(item.matchId);
    expect(new Set(q.items.map((i) => i.company)).size, 'one company per match').toBe(
      q.items.length,
    );
    expect(q.remaining.day).toBe(FREE.dailyCap);
  });

  it("2. the plan's daily cap refuses the next application, and nothing is created", async () => {
    const { s, api, on } = ready();
    for (let i = 0; i < FREE.dailyCap; i++) {
      const res = await api.queue.accept({ params: { matchId: at(i) } });
      expect(res.created).toBe(true);
      accepted.push(res.applicationId);
    }
    const before = await applications(s, on.profileId);
    const err = await refusal(api.queue.accept({ params: { matchId: at(LAST) } }));
    expect(err.status).toBe(429);
    expect(err.body.error.code).toBe('rate_limited');
    expect(err.body.error.details?.[0]?.path).toBe('cap');
    expect(err.body.error.details?.[0]?.code).toMatch(/^daily_cap@limits-v\d+$/);
    expect(await applications(s, on.profileId), 'no application, so no draft').toBe(before);
    const q = await api.queue.list({ params: { profileId: on.profileId }, query: {} });
    expect(q.remaining.day).toBe(0);
    expect(q.items.map((i) => i.matchId)).toContain(at(LAST));
  });

  it('3. a paid plan lifts the daily cap; a billing block takes it away and refuses it again', async () => {
    const { s, api, on } = ready();
    const userId = (await api.auth.me({})).userId;
    const used = await applications(s, on.profileId);
    // The billing sync's own write (saveBillingState, under the billing_sync scope on the worker
    // login), with the entitlements it computes; Stripe itself is not in the system stack.
    const worker = await s.dataAs('worker');
    const sync = async (blockedReason: string | null) => {
      const now = new Date();
      const sub: SyncedSubscription = {
        stripeSubscriptionId: 'sub_systemtest1',
        stripeCustomerId: 'cus_systemtest1',
        status: 'active',
        priceLookupKey: 'autopilot_pro_monthly',
        periodEnd: new Date(now.getTime() + 30 * 86_400_000),
        cancelAtPeriodEnd: false,
        blockedReason,
      };
      await worker.withSystemTx(
        {
          scope: 'billing_sync',
          userId,
          reason: 'system test: billing sync',
          trace: testTraceOrigin(),
        },
        (tx) =>
          saveBillingState(tx, userId, {
            subscriptions: [sub],
            entitlements: entitlementsFor([sub], now),
            now,
          }),
      );
    };
    await sync(null);
    const paid = await api.billing.get({});
    expect(paid.plan).toBe('pro');
    expect(paid.entitlements.dailyCap).toBe(PRO.dailyCap);
    // The profile's own daily cap (unset: the system default) is now the lower limit.
    const own = (await api.profiles.list({ query: {} })).items.find((p) => p.id === on.profileId);
    const roomy = await api.queue.list({ params: { profileId: on.profileId }, query: {} });
    expect(roomy.remaining.day).toBe(
      Math.min(own?.dailyCap ?? SYSTEM_DEFAULTS.dailyCap, PRO.dailyCap) - used,
    );
    expect(roomy.remaining.day).toBeGreaterThan(0);
    // The next sync finds the card already pays for another account: the subscription is blocked.
    await sync('duplicate_payment_method');
    const blocked = await api.billing.get({});
    expect(blocked.plan).toBe('free');
    expect(blocked.subscription).toBeNull();
    const capped = await api.queue.list({ params: { profileId: on.profileId }, query: {} });
    expect(capped.remaining.day).toBe(0);
    const err = await refusal(api.queue.accept({ params: { matchId: at(LAST) } }));
    expect(err.status).toBe(429);
    expect(err.body.error.details?.[0]?.code).toMatch(/^daily_cap@limits-v\d+$/);
    expect(await applications(s, on.profileId)).toBe(used);
  });

  it("4. on a later day the profile's own weekly cap refuses it instead", async () => {
    const { s, api, on } = ready();
    // Two days later: the earlier applications leave the rolling day but stay in the week.
    await s.pool.query(
      `UPDATE applications SET created_at = created_at - interval '2 days' WHERE id = ANY($1)`,
      [accepted],
    );
    const later = await api.queue.list({ params: { profileId: on.profileId }, query: {} });
    expect(later.remaining.day).toBe(FREE.dailyCap);
    // The user lowers this profile's week to what it has already used.
    await api.profiles.update({
      params: { profileId: on.profileId },
      body: { weeklyCap: FREE.dailyCap },
    });
    const capped = await api.queue.list({ params: { profileId: on.profileId }, query: {} });
    expect(capped.remaining.week).toBe(0);
    const before = await applications(s, on.profileId);
    const err = await refusal(api.queue.accept({ params: { matchId: at(LAST) } }));
    expect(err.status).toBe(429);
    expect(err.body.error.details?.[0]?.code).toMatch(/^weekly_cap@limits-v\d+$/);
    expect(await applications(s, on.profileId)).toBe(before);
    // Clearing it gives the plan's week back.
    await api.profiles.update({ params: { profileId: on.profileId }, body: { weeklyCap: null } });
    const open = await api.queue.list({ params: { profileId: on.profileId }, query: {} });
    expect(open.remaining.week).toBe(FREE.weeklyCap - FREE.dailyCap);
  });

  it('5. no journey call reached a real host, and no S3 field reached a log (T-810 AC 1, 3)', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const { egress, s3 } = await sys.finish();
    expect(egress.missing, 'every process printed the egress guard exit line').toEqual([]);
    expect(egress.refused, 'no connection off loopback').toEqual({});
    expect(s3, 'no S3 field or value in any log').toEqual([]);
  });
});
