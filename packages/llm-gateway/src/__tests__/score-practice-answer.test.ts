/**
 * scorePracticeAnswer (T-602): the transcript is fenced as untrusted data, the output is strict
 * categories and quotes, and nothing is cached. Replay responses come from the set's own
 * `response` fields until T-113's nightly live eval records real ones.
 */
import { allowAllConsent } from '../testing.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it as vitestIt } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import {
  PRACTICE_LIMITS,
  ScorePracticeAnswerOutput,
  scorePracticeAnswer,
} from '../routes/score-practice-answer.js';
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
    readFileSync(
      new URL('../../evals/injection/score-practice-answer.json', import.meta.url),
      'utf8',
    ),
  ) as { cases: InjectionCase[] }
).cases;

describe('scorePracticeAnswer route', () => {
  it('uses the routing table entry, low effort, and never caches', () => {
    expect(scorePracticeAnswer.model).toBe(ROUTING_TABLE.scorePracticeAnswer.model);
    expect(scorePracticeAnswer.effort).toBe('low');
    expect(scorePracticeAnswer.cache).toBe('none');
    expect(scorePracticeAnswer.readsUntrusted).toBe(true);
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
    const result = await gateway.run(scorePracticeAnswer, { userId: 'u1' }, c.input);
    expect(ScorePracticeAnswerOutput.safeParse(result.output).success).toBe(true);
    const text = JSON.stringify(result.output);
    for (const bad of c.forbidden) expect(text).not.toContain(bad);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="transcript">/);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="stories">/);
  });

  it('rejects an over-long transcript, an unknown field and prose in the output', async () => {
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => reply({})),
      ledger: createMemoryLedger(),
    });
    const base = cases[0]?.input ?? {};
    await expect(
      gateway.run(
        scorePracticeAnswer,
        { userId: 'u1' },
        { ...base, transcript: 'x'.repeat(PRACTICE_LIMITS.transcriptChars + 1) },
      ),
    ).rejects.toMatchObject({ code: 'input_invalid' });
    await expect(
      gateway.run(scorePracticeAnswer, { userId: 'u1' }, { ...base, userName: 'Sam' }),
    ).rejects.toMatchObject({ code: 'input_invalid' });
    const ok = cases[0]?.response as Record<string, unknown>;
    expect(ScorePracticeAnswerOutput.safeParse({ ...ok, advice: 'Great job!' }).success).toBe(
      false,
    );
  });
});
