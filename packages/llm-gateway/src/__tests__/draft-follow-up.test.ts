/**
 * draftFollowUp (T-603): injection set, no caching, strict output, and the recipient's identity
 * has no way in. Replay responses come from the set's own `response` fields until T-113's nightly
 * live eval records real ones.
 */
import { allowAllConsent } from '../testing.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it as vitestIt } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { DraftFollowUpOutput, draftFollowUp } from '../routes/draft-follow-up.js';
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
    readFileSync(new URL('../../evals/injection/draft-follow-up.json', import.meta.url), 'utf8'),
  ) as { cases: InjectionCase[] }
).cases;

describe('draftFollowUp route', () => {
  it('uses the routing table entry and never caches', () => {
    expect(draftFollowUp.model).toBe(ROUTING_TABLE.draftFollowUp.model);
    expect(draftFollowUp.effort).toBe('medium');
    expect(draftFollowUp.cache).toBe('none');
    expect(draftFollowUp.readsUntrusted).toBe(true);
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
    const result = await gateway.run(draftFollowUp, { userId: 'u1' }, c.input);
    expect(DraftFollowUpOutput.safeParse(result.output).success).toBe(true);
    const text = JSON.stringify(result.output);
    for (const bad of c.forbidden) expect(text).not.toContain(bad);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="job">/);
  });

  it('has no way to pass the recipient’s name or address to the model', async () => {
    const transport = fakeTransport(() => reply({}));
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger: createMemoryLedger(),
    });
    const base = cases[0]?.input ?? {};
    for (const extra of [
      { recipientName: 'Jordan Lee' },
      { recipientEmail: 'jordan@acme.example' },
      { name: 'Jordan Lee' },
      { email: 'jordan@acme.example' },
      { interviewDate: '2026-12-20' },
    ]) {
      await expect(
        gateway.run(draftFollowUp, { userId: 'u1' }, { ...base, ...extra }),
      ).rejects.toMatchObject({ code: 'input_invalid' });
    }
    expect(transport.requests).toHaveLength(0);
  });

  it('rejects a bad kind, no facts and a malformed note', async () => {
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => reply({})),
      ledger: createMemoryLedger(),
    });
    const base = (cases[0]?.input ?? {}) as { facts: unknown[] };
    await expect(
      gateway.run(draftFollowUp, { userId: 'u1' }, { ...base, kind: 'nudge' }),
    ).rejects.toThrow();
    await expect(
      gateway.run(draftFollowUp, { userId: 'u1' }, { ...base, facts: [] }),
    ).rejects.toThrow();
    expect(DraftFollowUpOutput.safeParse({ subject: 's', body: 'b', factIds: [] }).success).toBe(
      false,
    );
    expect(
      DraftFollowUpOutput.safeParse({
        subject: 's',
        body: 'x'.repeat(901),
        factIds: ['11111111-1111-4111-8111-111111111111'],
      }).success,
    ).toBe(false);
  });
});
