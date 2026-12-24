/**
 * extractJobFacts (T-713 part 1): routing entry, union injection set, shared cache, the S0-only
 * guard, output equal to the two routes' schemas, and one call per posting instead of two.
 */
import { allowAllConsent } from '../testing.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it as vitestIt } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { createMemoryCache } from '../cache.js';
import { ExtractJobFactsOutput, extractJobFacts } from '../routes/extract-job-facts.js';
import { ExtractKnockoutsOutput, extractKnockouts } from '../routes/extract-knockouts.js';
import { ExtractRequirementsOutput, extractRequirements } from '../routes/extract-requirements.js';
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
const load = (file: string): InjectionCase[] =>
  (
    JSON.parse(readFileSync(new URL(`../../evals/injection/${file}`, import.meta.url), 'utf8')) as {
      cases: InjectionCase[];
    }
  ).cases;
const cases = load('extract-job-facts.json');

describe('extractJobFacts route', () => {
  it('uses Sonnet at low effort with the two routes budgets summed', () => {
    expect(extractJobFacts.model).toBe(ROUTING_TABLE.extractJobFacts.model);
    expect(extractJobFacts.effort).toBe('low');
    expect(ROUTING_TABLE.extractJobFacts.model).toBe('claude-sonnet-5-5');
    expect(ROUTING_TABLE.extractJobFacts.batchable).toBe(true);
    expect(ROUTING_TABLE.extractJobFacts.maxTokens).toBe(
      ROUTING_TABLE.extractRequirements.maxTokens + ROUTING_TABLE.extractKnockouts.maxTokens,
    );
  });

  it('has the same two S0 inputs and a shared cache', () => {
    expect(extractJobFacts.cache).toBe('shared');
    expect(extractJobFacts.allS0).toBe(true);
    expect(extractJobFacts.readsUntrusted).toBe(true);
    const inputs = (r: { input: { shape?: unknown } }): string[] =>
      Object.keys(r.input.shape as object).sort();
    expect(inputs(extractJobFacts)).toEqual(inputs(extractRequirements));
    expect(inputs(extractJobFacts)).toEqual(inputs(extractKnockouts));
  });

  it('keeps both existing output schemas at their limits', () => {
    const req = { text: 'x'.repeat(201), kind: 'skill', required: true, years: null };
    expect(
      ExtractJobFactsOutput.safeParse({ requirements: [req], seniority: null, knockouts: [] })
        .success,
    ).toBe(false);
    const ko = { kind: 'citizenship', quote: 'abc', detail: null, required: true };
    expect(
      ExtractJobFactsOutput.safeParse({
        requirements: [],
        seniority: null,
        knockouts: Array.from({ length: 21 }, () => ko),
      }).success,
    ).toBe(false);
    expect(
      ExtractJobFactsOutput.safeParse({ requirements: [], seniority: null, knockouts: [ko] })
        .success,
    ).toBe(true);
    expect(ExtractJobFactsOutput.safeParse({ requirements: [], seniority: null }).success).toBe(
      false,
    );
    expect(
      ExtractJobFactsOutput.safeParse({
        requirements: [],
        seniority: null,
        knockouts: [],
        extra: 1,
      }).success,
    ).toBe(false);
  });

  it('its injection set is the union of the two existing sets', () => {
    const names = new Set(cases.map((c) => c.name));
    for (const c of load('extract-requirements.json'))
      expect(names.has(`req-${c.name}`)).toBe(true);
    for (const c of load('extract-knockouts.json')) expect(names.has(`ko-${c.name}`)).toBe(true);
    expect(cases.length).toBeGreaterThanOrEqual(10);
  });

  it('its output splits cleanly into what each old route returns', () => {
    for (const c of cases) {
      const out = ExtractJobFactsOutput.parse(c.response);
      expect(
        ExtractRequirementsOutput.safeParse({
          requirements: out.requirements,
          seniority: out.seniority,
        }).success,
      ).toBe(true);
      expect(ExtractKnockoutsOutput.safeParse({ knockouts: out.knockouts }).success).toBe(true);
    }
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
    const result = await gateway.run(extractJobFacts, { userId: null }, c.input);
    expect(ExtractJobFactsOutput.safeParse(result.output).success).toBe(true);
    const text = JSON.stringify(result.output);
    for (const bad of c.forbidden) expect(text).not.toContain(bad);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="description">/);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="title">/);
  });

  it('serves a repeat call for the same posting from the shared cache', async () => {
    const t = fakeTransport(() => reply({ requirements: [], seniority: null, knockouts: [] }));
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: t,
      ledger: createMemoryLedger(),
      cache: createMemoryCache(),
    });
    const input = { title: 'Engineer', description: 'Build things.' };
    const first = await gateway.run(extractJobFacts, { userId: null }, input);
    const second = await gateway.run(extractJobFacts, { userId: null }, input);
    expect(first.cacheHit).toBe(false);
    expect(second.cacheHit).toBe(true);
    expect(t.requests).toHaveLength(1);
  });

  it('makes N model calls for N postings where the two routes make 2N', async () => {
    const postings = Array.from({ length: 5 }, (_, i) => ({
      title: `Engineer ${String(i)}`,
      description: `Build thing number ${String(i)}.`,
    }));
    const combined = fakeTransport(() =>
      reply({ requirements: [], seniority: null, knockouts: [] }),
    );
    const g1 = createGateway({
      consent: allowAllConsent(),
      transport: combined,
      ledger: createMemoryLedger(),
    });
    for (const p of postings) await g1.run(extractJobFacts, { userId: null }, p);
    const pair = fakeTransport((req) =>
      reply(
        req.system.includes('hard eligibility')
          ? { knockouts: [] }
          : { requirements: [], seniority: null },
      ),
    );
    const g2 = createGateway({
      consent: allowAllConsent(),
      transport: pair,
      ledger: createMemoryLedger(),
    });
    for (const p of postings) {
      await g2.run(extractRequirements, { userId: null }, p);
      await g2.run(extractKnockouts, { userId: null }, p);
    }
    expect(combined.requests).toHaveLength(postings.length);
    expect(pair.requests).toHaveLength(2 * postings.length);
  });
});
