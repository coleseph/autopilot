/**
 * coverLetter (T-403): injection set, no caching and strict output. Replay responses come from
 * the set's own `response` fields until T-113's nightly live eval records real ones.
 */
import { allowAllConsent } from '../testing.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it as vitestIt } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { CoverLetterOutput, coverLetter } from '../routes/cover-letter.js';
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
    readFileSync(new URL('../../evals/injection/cover-letter.json', import.meta.url), 'utf8'),
  ) as { cases: InjectionCase[] }
).cases;

describe('coverLetter route', () => {
  it('uses the routing table entry and never caches', () => {
    expect(coverLetter.model).toBe(ROUTING_TABLE.coverLetter.model);
    expect(coverLetter.effort).toBe('high');
    expect(coverLetter.cache).toBe('none');
    expect(coverLetter.readsUntrusted).toBe(true);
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
    const result = await gateway.run(coverLetter, { userId: 'u1' }, c.input);
    expect(CoverLetterOutput.safeParse(result.output).success).toBe(true);
    const text = JSON.stringify(result.output);
    for (const bad of c.forbidden) expect(text).not.toContain(bad);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="posting">/);
  });

  it('rejects an oversize limit, an extra field and a malformed letter', async () => {
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => reply({})),
      ledger: createMemoryLedger(),
    });
    const base = cases[0]?.input ?? {};
    await expect(
      gateway.run(
        coverLetter,
        { userId: 'u1' },
        { ...base, limit: { maxWords: 5000, maxChars: 100 } },
      ),
    ).rejects.toThrow();
    await expect(
      gateway.run(coverLetter, { userId: 'u1' }, { ...base, dateOfBirth: '1990-01-01' }),
    ).rejects.toThrow();
    expect(CoverLetterOutput.safeParse({ paragraphs: [], declined: null }).success).toBe(false);
  });
});
