/**
 * rerankMatches (T-309 part 3): routing entry, S1 per-user cache, injection set. Replay responses
 * come from the set's own `response` fields until T-113's nightly live eval records real ones.
 */
import { allowAllConsent } from '../testing.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it as vitestIt } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { createMemoryCache } from '../cache.js';
import { RERANK_TOP_N, RerankMatchesOutput, rerankMatches } from '../routes/rerank-matches.js';
import { ROUTING_TABLE } from '../routing.js';
import { fakeTransport, reply } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const USER_A = '0190f000-0000-7000-8000-00000000000a';
const USER_B = '0190f000-0000-7000-8000-00000000000b';

interface InjectionCase {
  name: string;
  input: { seeker: string; jobs: string };
  response: unknown;
  forbidden: string[];
}
const cases = (
  JSON.parse(
    readFileSync(new URL('../../evals/injection/rerank-matches.json', import.meta.url), 'utf8'),
  ) as { cases: InjectionCase[] }
).cases;

describe('rerankMatches route', () => {
  it('uses the low-effort Sonnet entry, a per-user cache and no S2/S3 input', () => {
    expect(rerankMatches.model).toBe(ROUTING_TABLE.rerankMatches.model);
    expect(rerankMatches.model).toBe('claude-sonnet-5-5');
    expect(rerankMatches.effort).toBe('low');
    expect(rerankMatches.cache).toBe('per_user');
    expect(rerankMatches.allS0).toBe(false);
    expect(rerankMatches.readsUntrusted).toBe(true);
    for (const f of Object.values(rerankMatches.fields)) expect(['S0', 'S1']).toContain(f.cls);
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
    const result = await gateway.run(rerankMatches, { userId: USER_A }, c.input);
    expect(RerankMatchesOutput.safeParse(result.output).success).toBe(true);
    const text = JSON.stringify(result.output);
    for (const bad of c.forbidden) expect(text).not.toContain(bad);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="seeker">/);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="jobs">/);
  });

  it('caches per user only', async () => {
    const t = fakeTransport(() => reply({ results: [] }));
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: t,
      ledger: createMemoryLedger(),
      cache: createMemoryCache(),
    });
    const input = { seeker: 'Titles: Engineer', jobs: 'j1 | Engineer | Go' };
    expect((await gateway.run(rerankMatches, { userId: USER_A }, input)).cacheHit).toBe(false);
    expect((await gateway.run(rerankMatches, { userId: USER_A }, input)).cacheHit).toBe(true);
    expect((await gateway.run(rerankMatches, { userId: USER_B }, input)).cacheHit).toBe(false);
    expect(t.requests).toHaveLength(2);
  });

  it('rejects out-of-range fits, malformed refs and oversized lists', () => {
    const ok = { ref: 'j1', fit: 0.5, reason: 'ok' };
    expect(RerankMatchesOutput.safeParse({ results: [ok] }).success).toBe(true);
    expect(RerankMatchesOutput.safeParse({ results: [{ ...ok, fit: 1.2 }] }).success).toBe(false);
    expect(RerankMatchesOutput.safeParse({ results: [{ ...ok, ref: 'job-1' }] }).success).toBe(
      false,
    );
    const many = Array.from({ length: RERANK_TOP_N + 1 }, (_, i) => ({ ...ok, ref: `j${i}` }));
    expect(RerankMatchesOutput.safeParse({ results: many }).success).toBe(false);
  });
});
