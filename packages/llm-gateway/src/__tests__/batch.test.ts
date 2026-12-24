/** T-713 part 3: the gateway batch transport, with a fake provider (no network, no live batch). */
import { describe, expect, it as vitestIt } from 'vitest';
import { allowAllConsent } from '../testing.js';
import {
  MAX_OPEN_BATCH_HOLDS,
  createMemoryBudget,
  createMemoryRouteSpend,
  type BudgetRequest,
} from '../budget.js';
import { MAX_BATCH_ITEMS, batchBlocker } from '../batch.js';
import { LlmGatewayError } from '../errors.js';
import { createMemoryCache } from '../cache.js';
import { createFakeBatchTransport } from '../fake-batch.js';
import { createGateway, fixtureKeyFor } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { costMicros } from '../models.js';
import type { ModelTransport } from '../transport.js';
import { publicRoute, reply, USAGE, userRoute } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const A = { description: 'Must be authorized to work in the US.' };
const B = { description: 'Must be able to relocate to Denver.' };
const answer = reply({ knockouts: ['x'] });

function setup(
  respond: Parameters<typeof createFakeBatchTransport>[0] = () => Promise.resolve(answer),
  fake: Parameters<typeof createFakeBatchTransport>[1] = {},
) {
  const batch = createFakeBatchTransport(respond, fake);
  const transport: ModelTransport = {
    kind: 'replay',
    batch,
    send: () => Promise.reject(new Error('a batch must not use the single-call path')),
  };
  const ledger = createMemoryLedger();
  const routeSpend = createMemoryRouteSpend();
  const reserves: BudgetRequest[] = [];
  const inner = createMemoryBudget({ userSpent: () => Promise.resolve(0), routeSpend });
  const budget = {
    ...inner,
    reserve: (req: BudgetRequest) => {
      reserves.push(req);
      return inner.reserve(req);
    },
  };
  const cache = createMemoryCache();
  const gateway = createGateway({
    consent: allowAllConsent(),
    transport,
    ledger,
    budget,
    cache,
    routeSpend,
  });
  return { batch, gateway, ledger, routeSpend, reserves, cache };
}

describe('submitBatch / collectBatch', () => {
  it('takes one shared batch hold, sends one request per distinct input, and skips bad and cached items', async () => {
    const { gateway, batch, reserves } = setup();
    const sub = await gateway.submitBatch(publicRoute, [
      { key: 'job-1', input: A },
      { key: 'job-2', input: A }, // same input: one request, two keys
      { key: 'job-3', input: B },
      { key: 'job-4', input: { description: 5 } },
    ]);
    expect(sub.rejected).toHaveLength(1);
    expect(sub.rejected[0]?.key).toBe('job-4');
    expect(sub.rejected[0]?.reason).toContain('description');
    expect(sub.submitted.map((s) => s.key)).toEqual(['job-1', 'job-2', 'job-3']);
    expect(sub.submitted[0]?.fixtureKey).toBe(sub.submitted[1]?.fixtureKey);
    expect(sub.handle).not.toBeNull();
    expect(batch.created.get(sub.handle?.batchId ?? '')).toHaveLength(2);
    expect(reserves).toHaveLength(1);
    expect(reserves[0]).toMatchObject({ userId: null, batch: true, route: 'extractKnockouts' });
  });

  it('is in_progress until the batch ends, then settles one hold at the batch price and fills the shared cache', async () => {
    const { gateway, batch, ledger, routeSpend, cache } = setup();
    const sub = await gateway.submitBatch(publicRoute, [
      { key: 'a', input: A },
      { key: 'b', input: B },
    ]);
    const handle = sub.handle;
    if (handle === null) throw new Error('no handle');
    expect(await gateway.collectBatch(publicRoute, handle)).toEqual({ state: 'in_progress' });
    batch.finish(handle.batchId);
    const done = await gateway.collectBatch(publicRoute, handle);
    if (done.state !== 'ended') throw new Error('not ended');
    const each = costMicros(publicRoute.model, USAGE, { batch: true });
    expect(each).toBe(costMicros(publicRoute.model, USAGE) / 2);
    expect(done.costUsdMicros).toBe(2 * each);
    expect(done.results.every((r) => r.ok)).toBe(true);
    expect(await routeSpend.spentSince('extractKnockouts', new Date())).toBe(2 * each);
    const rows = ledger.rows.filter((r) => r.outcome === 'ok');
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.userId === null && r.costUsdMicros === each)).toBe(true);
    // The synchronous path now hits the shared cache: no provider call, no cost.
    const again = await gateway.run(publicRoute, { userId: null }, A);
    expect(again.cacheHit).toBe(true);
    expect(cache).toBeDefined();
    // And a second batch for the same inputs sends nothing.
    const second = await gateway.submitBatch(publicRoute, [{ key: 'a', input: A }]);
    expect(second.handle).toBeNull();
    expect(second.cached).toHaveLength(1);
  });

  it('records refusals and failed items per item and still settles what was spent', async () => {
    const { gateway, batch, ledger } = setup((req) =>
      req.user.includes('Denver')
        ? Promise.resolve(reply({}, { stopReason: 'refusal', refusalCategory: 'cyber' }))
        : req.user.includes('US')
          ? Promise.resolve(answer)
          : Promise.resolve('expired'),
    );
    const sub = await gateway.submitBatch(publicRoute, [
      { key: 'a', input: A },
      { key: 'b', input: B },
      { key: 'c', input: { description: 'Third posting.' } },
    ]);
    const handle = sub.handle;
    if (handle === null) throw new Error('no handle');
    batch.finish(handle.batchId);
    const done = await gateway.collectBatch(publicRoute, handle);
    if (done.state !== 'ended') throw new Error('not ended');
    expect(done.results.map((r) => (r.ok ? 'ok' : r.code))).toEqual(['ok', 'refused', 'transient']);
    expect(ledger.rows.map((r) => r.outcome).sort()).toEqual(['ok', 'refused', 'transport_failed']);
    const each = costMicros(publicRoute.model, USAGE, { batch: true });
    expect(done.costUsdMicros).toBe(2 * each); // the expired item cost nothing
  });

  it('refuses a route that is not batchable, not all-S0, or not shared-cached', async () => {
    const { gateway } = setup();
    expect(batchBlocker(publicRoute)).toBeNull();
    expect(batchBlocker(userRoute)).not.toBeNull();
    await expect(gateway.submitBatch(userRoute, [{ key: 'a', input: {} }])).rejects.toMatchObject({
      code: 'input_invalid',
    });
  });

  it('refuses more than the batch cap, and a transport with no batch support', async () => {
    const { gateway } = setup();
    const many = Array.from({ length: MAX_BATCH_ITEMS + 1 }, (_, i) => ({
      key: String(i),
      input: { description: `posting ${String(i)}` },
    }));
    await expect(gateway.submitBatch(publicRoute, many)).rejects.toMatchObject({
      code: 'input_invalid',
    });
    const bare = createGateway({
      consent: allowAllConsent(),
      transport: { kind: 'replay', send: () => Promise.reject(new Error('no')) },
      ledger: createMemoryLedger(),
    });
    await expect(bare.submitBatch(publicRoute, [{ key: 'a', input: A }])).rejects.toMatchObject({
      code: 'transport_failed',
    });
  });

  it('allows only two open batches per route, and a cancelled one frees its slot', async () => {
    const { gateway, batch } = setup();
    const send = (n: number) =>
      gateway.submitBatch(publicRoute, [
        { key: 'k', input: { description: `posting ${String(n)}` } },
      ]);
    const handles = [];
    for (let i = 0; i < MAX_OPEN_BATCH_HOLDS; i += 1) handles.push((await send(i)).handle);
    await expect(send(9)).rejects.toMatchObject({ code: 'over_budget' });
    const first = handles[0];
    if (!first) throw new Error('no handle');
    await gateway.cancelBatch(publicRoute, first);
    expect(batch.cancelled).toEqual([first.batchId]);
    expect((await send(10)).handle).not.toBeNull();
  });

  it('settles a cancelled batch from what the provider already processed, not at zero', async () => {
    const { gateway, routeSpend } = setup(undefined, { processedBeforeCancel: 1 });
    const sub = await gateway.submitBatch(publicRoute, [
      { key: 'a', input: A },
      { key: 'b', input: B },
    ]);
    if (sub.handle === null) throw new Error('no handle');
    expect(await gateway.cancelBatch(publicRoute, sub.handle)).toBe('settled');
    const each = costMicros(publicRoute.model, USAGE, { batch: true });
    expect(await routeSpend.spentSince('extractKnockouts', new Date())).toBe(each);
  });

  it('keeps the hold open when a cancelled batch is still winding down', async () => {
    const { gateway, batch } = setup();
    const sub = await gateway.submitBatch(publicRoute, [{ key: 'a', input: A }]);
    if (sub.handle === null) throw new Error('no handle');
    batch.cancel = () => Promise.resolve(); // accepted, but the provider reports canceling
    expect(await gateway.cancelBatch(publicRoute, sub.handle)).toBe('pending');
    const again = await gateway.submitBatch(publicRoute, [
      { key: 'a', input: { description: 'x' } },
    ]);
    const third = gateway.submitBatch(publicRoute, [{ key: 'a', input: { description: 'y' } }]);
    expect(again.handle).not.toBeNull();
    await expect(third).rejects.toMatchObject({ code: 'over_budget' });
  });

  it('refuses when the route day cannot hold the batch, and sends nothing', async () => {
    const batch = createFakeBatchTransport(() => Promise.resolve(answer));
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: { kind: 'replay', batch, send: () => Promise.reject(new Error('no')) },
      ledger: createMemoryLedger(),
      limits: { userDailyMicros: 1_000_000, routeDailyMicros: {}, defaultRouteDailyMicros: 10 },
    });
    await expect(gateway.submitBatch(publicRoute, [{ key: 'a', input: A }])).rejects.toMatchObject({
      code: 'over_budget',
    });
    expect(batch.created.size).toBe(0);
  });

  const withCreate = (create: (items: never) => Promise<string>) => {
    const batch = createFakeBatchTransport(() => Promise.resolve(answer));
    const realCreate = batch.create.bind(batch);
    let fail = true;
    batch.create = (items) => (fail ? create(items as never) : realCreate(items));
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: { kind: 'replay', batch, send: () => Promise.reject(new Error('no')) },
      ledger: createMemoryLedger(),
    });
    return { gateway, batch, heal: () => (fail = false) };
  };

  it('releases the hold when the provider definitely refuses to create the batch (4xx)', async () => {
    const { gateway, heal } = withCreate(() =>
      Promise.reject(new LlmGatewayError('permanent', 'bad request', 'batch')),
    );
    for (let i = 0; i < MAX_OPEN_BATCH_HOLDS + 1; i += 1) {
      await expect(
        gateway.submitBatch(publicRoute, [{ key: 'a', input: { description: `p${String(i)}` } }]),
      ).rejects.toMatchObject({ code: 'permanent', ambiguousHoldId: undefined });
    }
    heal();
    expect(
      (await gateway.submitBatch(publicRoute, [{ key: 'a', input: A }])).handle,
    ).not.toBeNull();
  });

  it('keeps the hold open when create fails after the provider may have accepted it', async () => {
    const { gateway, heal } = withCreate(() => Promise.reject(new Error('socket hang up')));
    for (let i = 0; i < MAX_OPEN_BATCH_HOLDS; i += 1) {
      const err: unknown = await gateway
        .submitBatch(publicRoute, [{ key: 'a', input: { description: `p${String(i)}` } }])
        .catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'transient' });
      expect((err as LlmGatewayError).ambiguousHoldId).toEqual(expect.any(String));
    }
    heal();
    // Both holds are still open, so the route is at its cap: the spend cannot escape the budget.
    await expect(gateway.submitBatch(publicRoute, [{ key: 'a', input: A }])).rejects.toMatchObject({
      code: 'over_budget',
    });
  });

  it('keys a result by the same fixture key the single-call path uses', async () => {
    const { gateway } = setup();
    const sub = await gateway.submitBatch(publicRoute, [{ key: 'a', input: A }]);
    expect(sub.submitted[0]?.fixtureKey).toBe(fixtureKeyFor(publicRoute, A));
  });
});
