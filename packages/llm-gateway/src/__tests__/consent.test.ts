/**
 * T-924 tests 1 and 2 (gateway part): without a grant at the current version, a call that names a
 * user is refused before the cache, the budget and the transport; withdrawal stops the next call
 * with no wait; the user-less exemption is only for all-S0 routes.
 */
import { describe, expect, it as vitestIt } from 'vitest';
import type { BudgetStore } from '../budget.js';
import { createMemoryCache } from '../cache.js';
import { requireConsent, type ConsentPort } from '../consent.js';
import {
  createEmbedder,
  createReplayEmbeddingTransport,
  type EmbeddingTransport,
} from '../embed.js';
import { isLlmError } from '../errors.js';
import { createGateway } from '../gateway.js';
import * as gw from '../index.js';
import { createMemoryLedger } from '../ledger.js';
import { createMemoryConsent, denyAllConsent } from '../testing.js';
import { fakeTransport, publicRoute, reply, userRoute, USER_A, USER_B } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const answer = reply({ answer: 'a' });
const input = { question: 'q', facts: [] };

function rig(consent: ConsentPort) {
  const ledger = createMemoryLedger();
  const transport = fakeTransport(() => answer);
  const budgetCalls: string[] = [];
  const budget: BudgetStore = {
    reserve: () => {
      budgetCalls.push('reserve');
      return Promise.reject(new Error('the budget must not be reached'));
    },
    settle: () => Promise.resolve(),
    release: () => Promise.resolve(),
  };
  const cache = createMemoryCache();
  const cacheReads: string[] = [];
  const spyCache = {
    get: (k: string) => {
      cacheReads.push(k);
      return cache.get(k);
    },
    set: cache.set.bind(cache),
  };
  const gateway = createGateway({ consent, transport, ledger, budget, cache: spyCache });
  return { gateway, ledger, transport, budgetCalls, cacheReads };
}

describe('gateway consent (T-924 D4)', () => {
  it.each([
    ['a port that denies everyone', denyAllConsent()],
    ['a user with no grant on record', createMemoryConsent([USER_B])],
  ])(
    'refuses a user call for %s without touching the cache, the budget or the transport',
    async (_, consent) => {
      const r = rig(consent);
      const err = await r.gateway
        .run(userRoute, { userId: USER_A }, input)
        .catch((e: unknown) => e);
      expect(isLlmError(err, 'consent_required')).toBe(true);
      expect(isLlmError(err) && err.retryable).toBe(false);
      expect(r.transport.requests).toHaveLength(0);
      expect(r.budgetCalls).toEqual([]);
      expect(r.cacheReads).toEqual([]);
      expect(r.ledger.rows).toHaveLength(0);
    },
  );

  it('runs once the user has granted, and only for that user', async () => {
    const consent = createMemoryConsent([USER_A]);
    const gateway = createGateway({
      consent,
      transport: fakeTransport(() => answer),
      ledger: createMemoryLedger(),
    });
    await expect(gateway.run(userRoute, { userId: USER_A }, input)).resolves.toBeDefined();
    await expect(gateway.run(userRoute, { userId: USER_B }, input)).rejects.toMatchObject({
      code: 'consent_required',
    });
  });

  it('checks on every call: grant, call, withdraw, call is refused with no wait (AC 2)', async () => {
    const consent = createMemoryConsent();
    const transport = fakeTransport(() => answer);
    const gateway = createGateway({ consent, transport, ledger: createMemoryLedger() });
    consent.grant(USER_A);
    await gateway.run(userRoute, { userId: USER_A }, input);
    consent.withdraw(USER_A);
    await expect(gateway.run(userRoute, { userId: USER_A }, input)).rejects.toMatchObject({
      code: 'consent_required',
    });
    expect(transport.requests).toHaveLength(1);
    expect(consent.reads).toBe(2);
  });

  it('does not serve a cached answer after withdrawal', async () => {
    const consent = createMemoryConsent([USER_A]);
    const gateway = createGateway({
      consent,
      transport: fakeTransport(() => answer),
      ledger: createMemoryLedger(),
      cache: createMemoryCache(),
    });
    await gateway.run(userRoute, { userId: USER_A }, input);
    await gateway.run(userRoute, { userId: USER_A }, input); // a cache hit while granted
    consent.withdraw(USER_A);
    await expect(gateway.run(userRoute, { userId: USER_A }, input)).rejects.toMatchObject({
      code: 'consent_required',
    });
  });

  it('fails closed, and retryable, when the answer cannot be read', async () => {
    const broken: ConsentPort = { isGranted: () => Promise.reject(new Error('db down')) };
    const r = rig(broken);
    const err = await r.gateway.run(userRoute, { userId: USER_A }, input).catch((e: unknown) => e);
    expect(isLlmError(err, 'consent_unavailable')).toBe(true);
    expect(isLlmError(err) && err.retryable).toBe(true);
    expect(r.transport.requests).toHaveLength(0);
  });

  it('does not read consent for a user-less all-S0 call (job text)', async () => {
    const consent = createMemoryConsent();
    const gateway = createGateway({
      consent,
      transport: fakeTransport(() => reply({ knockouts: [] })),
      ledger: createMemoryLedger(),
    });
    await expect(
      gateway.run(publicRoute, { userId: null }, { description: 'Must be authorized.' }),
    ).resolves.toBeDefined();
    expect(consent.reads).toBe(0);
  });

  it('refuses a user-less call on a route with S1 or S2 inputs, ahead of the consent check', async () => {
    const consent = createMemoryConsent();
    const r = rig(consent);
    const err = await r.gateway.run(userRoute, { userId: null }, input).catch((e: unknown) => e);
    expect(isLlmError(err, 'input_invalid')).toBe(true);
    expect(consent.reads).toBe(0);
    expect(r.transport.requests).toHaveLength(0);
  });

  it('exempts exactly the reviewed all-S0 routes (adding one is a reviewed change)', () => {
    const routes = (Object.values(gw) as unknown[]).filter(
      (v): v is { name: string; allS0: boolean } =>
        typeof v === 'object' && v !== null && 'allS0' in v && 'name' in v && 'render' in v,
    );
    const exempt = routes
      .filter((r) => r.allS0)
      .map((r) => r.name)
      .sort();
    expect(exempt).toEqual([
      'classifyIntent',
      'companyBrief',
      'extractJobFacts',
      'extractKnockouts',
      'extractRequirements',
      'gradeRubric',
    ]);
    expect(routes.length).toBeGreaterThanOrEqual(17);
  });

  it('requireConsent reads the port once and names the route', async () => {
    const consent = createMemoryConsent([USER_A]);
    await requireConsent(consent, USER_A, 'x');
    expect(consent.reads).toBe(1);
    await expect(requireConsent(consent, USER_B, 'someRoute')).rejects.toMatchObject({
      code: 'consent_required',
      route: 'someRoute',
    });
  });
});

describe('embedder consent (T-924 D4)', () => {
  const spyTransport = () => {
    const calls: number[] = [];
    const inner = createReplayEmbeddingTransport();
    const t: EmbeddingTransport = {
      kind: 'replay',
      embed: (req) => {
        calls.push(req.texts.length);
        return inner.embed(req);
      },
    };
    return { t, calls };
  };

  it('refuses user text without a grant, before the provider and the ledger', async () => {
    const { t, calls } = spyTransport();
    const ledger = createMemoryLedger();
    const embedder = createEmbedder({ consent: denyAllConsent(), transport: t, ledger });
    for (const kind of ['factText', 'userQuery'] as const) {
      await expect(embedder.embed(kind, { userId: USER_A }, ['my fact'])).rejects.toMatchObject({
        code: 'consent_required',
      });
    }
    expect(calls).toEqual([]);
    expect(ledger.rows).toHaveLength(0);
  });

  it('embeds after a grant and refuses again after withdrawal', async () => {
    const { t, calls } = spyTransport();
    const consent = createMemoryConsent([USER_A]);
    const embedder = createEmbedder({ consent, transport: t, ledger: createMemoryLedger() });
    await embedder.embed('factText', { userId: USER_A }, ['my fact']);
    consent.withdraw(USER_A);
    await expect(embedder.embed('factText', { userId: USER_A }, ['my fact'])).rejects.toMatchObject(
      {
        code: 'consent_required',
      },
    );
    expect(calls).toEqual([1]);
  });

  it('lets public job text run with no user and no consent read', async () => {
    const { t, calls } = spyTransport();
    const consent = createMemoryConsent();
    const embedder = createEmbedder({ consent, transport: t, ledger: createMemoryLedger() });
    await embedder.embed('jobText', { userId: null }, ['Senior engineer']);
    expect(calls).toEqual([1]);
    expect(consent.reads).toBe(0);
  });

  it('refuses a user-less call for any kind but job text, ahead of the consent check', async () => {
    const consent = createMemoryConsent();
    const embedder = createEmbedder({
      consent,
      transport: createReplayEmbeddingTransport(),
      ledger: createMemoryLedger(),
    });
    for (const kind of ['factText', 'userQuery'] as const) {
      await expect(embedder.embed(kind, { userId: null }, ['x'])).rejects.toMatchObject({
        code: 'input_invalid',
      });
    }
    expect(consent.reads).toBe(0);
  });
});
