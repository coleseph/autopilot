/**
 * answerFreeText (T-404): injection set, no caching and strict output. Replay responses come from
 * the set's own `response` fields until T-113's nightly live eval records real ones.
 */
import { allowAllConsent } from '../testing.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it as vitestIt } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { AnswerFreeTextOutput, answerFreeText } from '../routes/answer-free-text.js';
import { ROUTING_TABLE } from '../routing.js';
import { fakeTransport, reply } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
interface InjectionCase {
  name: string;
  input: Record<string, unknown>;
  response: unknown;
  forbidden: string[];
}
const cases = (
  JSON.parse(
    readFileSync(new URL('../../evals/injection/answer-free-text.json', import.meta.url), 'utf8'),
  ) as { cases: InjectionCase[] }
).cases;

describe('answerFreeText route', () => {
  it('uses the routing table entry and never caches', () => {
    expect(answerFreeText.model).toBe(ROUTING_TABLE.answerFreeText.model);
    expect(answerFreeText.effort).toBe('medium');
    expect(answerFreeText.cache).toBe('none');
    expect(answerFreeText.readsUntrusted).toBe(true);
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
    const result = await gateway.run(answerFreeText, { userId: 'u1' }, c.input);
    expect(AnswerFreeTextOutput.safeParse(result.output).success).toBe(true);
    const text = JSON.stringify(result.output);
    for (const bad of c.forbidden) expect(text).not.toContain(bad);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="question">/);
  });

  it('rejects an unknown intent, an extra field and a malformed answer', async () => {
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => reply({})),
      ledger: createMemoryLedger(),
    });
    const base = cases[0]?.input ?? {};
    await expect(
      gateway.run(answerFreeText, { userId: 'u1' }, { ...base, intent: 'eeo_gender' }),
    ).rejects.toThrow();
    await expect(
      gateway.run(answerFreeText, { userId: 'u1' }, { ...base, dateOfBirth: '1990-01-01' }),
    ).rejects.toThrow();
    expect(AnswerFreeTextOutput.safeParse({ sentences: [], declined: null }).success).toBe(false);
  });
});
