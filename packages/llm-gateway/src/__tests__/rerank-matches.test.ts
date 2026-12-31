/**
 * rerankMatches (T-309 part 3): routing entry, S1 per-user cache, injection set. Replay responses
 * come from the set's own `response` fields until T-113's nightly live eval records real ones.
 */
import { allowAllConsent } from '../testing.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it as vitestIt } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { RERANK_TOP_N, RerankMatchesOutput, rerankMatches } from '../routes/rerank-matches.js';
import { ROUTING_TABLE } from '../routing.js';
import { fakeTransport, reply } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const USER_A = '0190f000-0000-7000-8000-00000000000a';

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
  it('uses the low-effort Sonnet entry, no cache (the worker stores answers, T-979) and no S2/S3 input', () => {
    expect(rerankMatches.model).toBe(ROUTING_TABLE.rerankMatches.model);
    expect(rerankMatches.model).toBe('claude-sonnet-5-5');
    expect(rerankMatches.effort).toBe('low');
    expect(rerankMatches.cache).toBe('none');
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

  it('T-979 AC 6: one job and twenty carry the same reference group and the own-judgement rule', async () => {
    const sent: string[] = [];
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport((req) => {
        sent.push(req.system);
        return reply({ results: [] });
      }),
      ledger: createMemoryLedger(),
    });
    const line = (i: number) => `j${i} | Engineer | Go`;
    await gateway.run(
      rerankMatches,
      { userId: USER_A },
      { seeker: 'Titles: Engineer', jobs: line(1) },
    );
    await gateway.run(
      rerankMatches,
      { userId: USER_A },
      {
        seeker: 'Titles: Engineer',
        jobs: Array.from({ length: RERANK_TOP_N }, (_, i) => line(i + 1)).join('\n'),
      },
    );
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(sent[1]);
    expect(sent[0]).toMatch(/not part of your list;\s+do not return them/u);
    expect(sent[0]).toMatch(/Judge each job on its own/u);
    // Four anchors from high to low.
    expect(
      [...(sent[0] ?? '').matchAll(/^- anchor: fit ([0-9.]+)/gmu)].map((m) => Number(m[1])),
    ).toEqual([0.95, 0.7, 0.4, 0.05]);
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
