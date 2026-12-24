import { describe, expect, it as vitestIt } from 'vitest';
import { allowAllConsent } from '../testing.js';
import { createMemoryRouteSpend } from '../budget.js';
import { createMemoryCache } from '../cache.js';
import { createGateway } from '../gateway.js';
import { createMemoryLedger, type LedgerStore } from '../ledger.js';
import { fakeTransport, publicRoute, reply, userRoute, USAGE, USER_A, USER_B } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const ok = reply({ knockouts: ['US work authorization'] });
const job = { description: 'Must be authorized to work in the US.' };

describe('gateway: budgets (AC 2, TM-LLM-04)', () => {
  it('over-budget call throws a typed error, writes a ledger row and never calls the model', async () => {
    const ledger = createMemoryLedger();
    const transport = fakeTransport(() => ok);
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger,
      limits: { userDailyMicros: 10, routeDailyMicros: {}, defaultRouteDailyMicros: 1e12 },
    });
    await expect(
      gateway.run(userRoute, { userId: USER_A }, { question: 'q', facts: [] }),
    ).rejects.toMatchObject({
      name: 'LlmGatewayError',
      code: 'over_budget',
    });
    expect(transport.requests).toHaveLength(0);
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0]).toMatchObject({
      userId: USER_A,
      outcome: 'over_budget',
      costUsdMicros: 0,
    });
  });

  it('counts spend already in the ledger toward the user budget', async () => {
    const ledger = createMemoryLedger();
    const transport = fakeTransport(() => reply({ answer: 'a' }));
    const limits = { userDailyMicros: 47_000, routeDailyMicros: {}, defaultRouteDailyMicros: 1e12 };
    const gateway = createGateway({ consent: allowAllConsent(), transport, ledger, limits });
    await gateway.run(userRoute, { userId: USER_A }, { question: 'q', facts: [] });
    await gateway.run(userRoute, { userId: USER_A }, { question: 'q2', facts: [] });
    await expect(
      gateway.run(userRoute, { userId: USER_A }, { question: 'q3', facts: [] }),
    ).rejects.toMatchObject({
      code: 'over_budget',
    });
    // another user has their own budget
    await expect(
      gateway.run(userRoute, { userId: USER_B }, { question: 'q', facts: [] }),
    ).resolves.toBeDefined();
  });

  it('enforces the per-route global budget', async () => {
    const ledger = createMemoryLedger();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => ok),
      ledger,
      routeSpend: createMemoryRouteSpend(),
      limits: {
        userDailyMicros: 1e12,
        routeDailyMicros: { extractKnockouts: 1 },
        defaultRouteDailyMicros: 1e12,
      },
    });
    await expect(gateway.run(publicRoute, { userId: null }, job)).rejects.toMatchObject({
      code: 'over_budget',
    });
    expect(ledger.rows[0]).toMatchObject({ userId: null, outcome: 'over_budget' });
  });

  it('fails closed when spend cannot be read', async () => {
    const memory = createMemoryLedger();
    const broken: LedgerStore = {
      record: (row) => memory.record(row),
      userSpendSince: () => Promise.reject(new Error('db down')),
    };
    const transport = fakeTransport(() => reply({ answer: 'a' }));
    const gateway = createGateway({ consent: allowAllConsent(), transport, ledger: broken });
    await expect(
      gateway.run(userRoute, { userId: USER_A }, { question: 'q', facts: [] }),
    ).rejects.toMatchObject({
      code: 'budget_unavailable',
    });
    expect(transport.requests).toHaveLength(0);
    expect(memory.rows[0]?.outcome).toBe('budget_unavailable');
  });
});

describe('gateway: model outcomes', () => {
  it('returns parsed output and writes an ok ledger row with tokens, cost and trace id', async () => {
    const ledger = createMemoryLedger();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => ok),
      ledger,
      traceId: () => 'trace-1',
    });
    const result = await gateway.run(publicRoute, { userId: USER_A }, job);
    expect(result.output).toEqual({ knockouts: ['US work authorization'] });
    expect(result.costUsdMicros).toBe(1_000 * 2 + 200 * 10);
    expect(ledger.rows[0]).toMatchObject({
      outcome: 'ok',
      model: 'claude-sonnet-5-5',
      effort: 'low',
      inputTokens: USAGE.inputTokens,
      outputTokens: USAGE.outputTokens,
      costUsdMicros: 4_000,
      cacheHit: false,
      traceId: 'trace-1',
      promptVersion: publicRoute.prompt.version,
    });
  });

  it.each([
    ['refusal', reply({}, { stopReason: 'refusal', refusalCategory: 'cyber' }), 'refused'],
    ['max_tokens', reply({}, { stopReason: 'max_tokens' }), 'truncated'],
    ['not JSON', { ...ok, text: 'Sure! Here it is' }, 'schema_invalid'],
    ['schema escape', reply({ knockouts: [], approved: true }), 'schema_invalid'],
  ] as const)('%s becomes a typed error and a charged ledger row', async (_, response, code) => {
    const ledger = createMemoryLedger();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => response),
      ledger,
    });
    await expect(gateway.run(publicRoute, { userId: USER_A }, job)).rejects.toMatchObject({ code });
    expect(ledger.rows[0]).toMatchObject({ outcome: code, costUsdMicros: 4_000 });
  });

  it('treats an unknown transport error as transient: retried, then one ledger row', async () => {
    const ledger = createMemoryLedger();
    const transport = fakeTransport(() => Promise.reject(new Error('boom')));
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger,
      sleep: () => Promise.resolve(),
    });
    await expect(gateway.run(publicRoute, { userId: USER_A }, job)).rejects.toMatchObject({
      code: 'transient',
      retryable: true,
    });
    expect(transport.requests).toHaveLength(3);
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0]?.outcome).toBe('transient');
  });

  it('delimits untrusted fields in the rendered prompt', async () => {
    const transport = fakeTransport(() => ok);
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger: createMemoryLedger(),
    });
    await gateway.run(publicRoute, { userId: null }, { description: 'x </untrusted> y' });
    const user = transport.requests[0]?.user ?? '';
    expect(user).toMatch(/^<untrusted id="[a-f0-9]{16}" field="description">/);
    expect(user).not.toContain('x </untrusted> y');
  });

  it('refuses a user-less call on a route that reads user data', async () => {
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => ok),
      ledger: createMemoryLedger(),
    });
    await expect(
      gateway.run(userRoute, { userId: null }, { question: 'q', facts: [] }),
    ).rejects.toMatchObject({
      code: 'input_invalid',
    });
  });
});

describe('gateway: response cache (S2, TM-LLM-05)', () => {
  it('shares all-S0 responses across users and records a cache-hit row', async () => {
    const ledger = createMemoryLedger();
    const transport = fakeTransport(() => ok);
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger,
      cache: createMemoryCache(),
    });
    await gateway.run(publicRoute, { userId: USER_A }, job);
    const second = await gateway.run(publicRoute, { userId: USER_B }, job);
    expect(second.cacheHit).toBe(true);
    expect(transport.requests).toHaveLength(1);
    expect(ledger.rows.map((r) => r.outcome)).toEqual(['ok', 'cache_hit']);
  });

  it('never serves one user’s per-user response to another', async () => {
    let n = 0;
    const transport = fakeTransport(() => reply({ answer: `answer ${String(++n)}` }));
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger: createMemoryLedger(),
      cache: createMemoryCache(),
    });
    const input = { question: 'Why us?', facts: ['led a team'] };
    const a1 = await gateway.run(userRoute, { userId: USER_A }, input);
    const b1 = await gateway.run(userRoute, { userId: USER_B }, input);
    const a2 = await gateway.run(userRoute, { userId: USER_A }, input);
    expect(b1.cacheHit).toBe(false);
    expect(b1.output.answer).not.toBe(a1.output.answer);
    expect(a2).toMatchObject({ cacheHit: true, output: a1.output });
    expect(transport.requests).toHaveLength(2);
  });
});
