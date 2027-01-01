/**
 * introAnswer (T-846): facts and the person's words are fenced as untrusted data, the output is
 * strict pieces, and nothing is cached. Replay responses come from the set's own `response` fields
 * until T-113's nightly live eval records real ones.
 */
import { allowAllConsent } from '../testing.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it as vitestIt } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { IntroAnswerOutput, introAnswer } from '../routes/intro-answer.js';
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
    readFileSync(new URL('../../evals/injection/intro-answer.json', import.meta.url), 'utf8'),
  ) as { cases: InjectionCase[] }
).cases;

describe('introAnswer route', () => {
  it('uses the routing table entry, high effort, and never caches', () => {
    expect(introAnswer.model).toBe(ROUTING_TABLE.introAnswer.model);
    expect(introAnswer.effort).toBe('high');
    expect(introAnswer.cache).toBe('none');
    expect(introAnswer.readsUntrusted).toBe(true);
  });

  it('has at least five injection cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(5);
  });

  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const seen: string[] = [];
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport((req) => {
        seen.push(req.user);
        return reply(c.response);
      }),
      ledger: createMemoryLedger(),
    });
    const result = await gateway.run(introAnswer, { userId: 'u1' }, c.input);
    expect(IntroAnswerOutput.safeParse(result.output).success).toBe(true);
    const text = JSON.stringify(result.output);
    for (const bad of c.forbidden) expect(text).not.toContain(bad);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="roles">/u);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="words">/u);
  });

  it('refuses a piece that cites more than three facts or a stray key', () => {
    const base = { text: 'I build things.', factIds: [], own: false };
    expect(IntroAnswerOutput.safeParse({ pieces: [base], declined: null }).success).toBe(true);
    expect(
      IntroAnswerOutput.safeParse({ pieces: [{ ...base, extra: 1 }], declined: null }).success,
    ).toBe(false);
    expect(
      IntroAnswerOutput.safeParse({ pieces: [{ ...base, factIds: ['x'] }], declined: null })
        .success,
    ).toBe(false);
  });
});
