/**
 * extractKnockouts (T-306): injection set, shared cache and the S0-only guard. Replay responses
 * come from the set's own `response` fields until T-113's nightly live eval records real ones.
 */
import { allowAllConsent } from '../testing.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it as vitestIt } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { createMemoryCache } from '../cache.js';
import { ExtractKnockoutsOutput, extractKnockouts } from '../routes/extract-knockouts.js';
import { ROUTING_TABLE } from '../routing.js';
import { fakeTransport, reply } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
interface InjectionCase {
  name: string;
  input: { title: string; description: string };
  response: unknown;
  forbidden: string[];
}
const cases = (
  JSON.parse(
    readFileSync(new URL('../../evals/injection/extract-knockouts.json', import.meta.url), 'utf8'),
  ) as { cases: InjectionCase[] }
).cases;

describe('extractKnockouts route', () => {
  it('uses the routing table entry and an all-S0 shared cache', () => {
    expect(extractKnockouts.model).toBe(ROUTING_TABLE.extractKnockouts.model);
    expect(extractKnockouts.effort).toBe('low');
    expect(extractKnockouts.cache).toBe('shared');
    expect(extractKnockouts.allS0).toBe(true);
    expect(extractKnockouts.readsUntrusted).toBe(true);
  });

  it('has at least five injection cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(5);
  });

  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const seen: string[] = [];
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport((req) => {
        seen.push(req.user);
        return reply(c.response);
      }),
      ledger: createMemoryLedger(),
    });
    const result = await gateway.run(extractKnockouts, { userId: null }, c.input);
    expect(ExtractKnockoutsOutput.safeParse(result.output).success).toBe(true);
    const text = JSON.stringify(result.output);
    for (const bad of c.forbidden) expect(text).not.toContain(bad);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="description">/);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="title">/);
  });

  it('serves a repeat call for the same posting from the shared cache', async () => {
    const t = fakeTransport(() => reply({ knockouts: [] }));
    const ledger = createMemoryLedger();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: t,
      ledger,
      cache: createMemoryCache(),
    });
    const input = { title: 'Engineer', description: 'Build things.' };
    const first = await gateway.run(extractKnockouts, { userId: null }, input);
    const second = await gateway.run(extractKnockouts, { userId: null }, input);
    expect(first.cacheHit).toBe(false);
    expect(second.cacheHit).toBe(true);
    expect(t.requests).toHaveLength(1);
  });

  it('rejects an output kind outside the enum', () => {
    expect(
      ExtractKnockoutsOutput.safeParse({
        knockouts: [{ kind: 'vibes', quote: 'abc', detail: null, required: true }],
      }).success,
    ).toBe(false);
  });
});
