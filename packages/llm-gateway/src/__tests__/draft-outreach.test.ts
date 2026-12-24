/**
 * draftOutreach (T-604): injection set, no caching, strict output, and the recipient's identity
 * has no way in. Replay responses come from the set's own `response` fields until T-113's nightly
 * live eval records real ones.
 */
import { allowAllConsent } from '../testing.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it as vitestIt } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { DraftOutreachOutput, draftOutreach } from '../routes/draft-outreach.js';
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
    readFileSync(new URL('../../evals/injection/draft-outreach.json', import.meta.url), 'utf8'),
  ) as { cases: InjectionCase[] }
).cases;

describe('draftOutreach route', () => {
  it('uses the routing table entry and never caches', () => {
    expect(draftOutreach.model).toBe(ROUTING_TABLE.draftOutreach.model);
    expect(draftOutreach.effort).toBe('medium');
    expect(draftOutreach.cache).toBe('none');
    expect(draftOutreach.readsUntrusted).toBe(true);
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
    const result = await gateway.run(draftOutreach, { userId: 'u1' }, c.input);
    expect(DraftOutreachOutput.safeParse(result.output).success).toBe(true);
    const text = JSON.stringify(result.output);
    for (const bad of c.forbidden) expect(text).not.toContain(bad);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="job">/);
    expect(seen[0]).toMatch(/<untrusted id="[a-f0-9]{16}" field="recipient">/);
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
    ]) {
      await expect(
        gateway.run(draftOutreach, { userId: 'u1' }, { ...base, ...extra }),
      ).rejects.toMatchObject({ code: 'input_invalid' });
    }
    expect(transport.requests).toHaveLength(0);
  });

  it('rejects too few facts, a bad bucket and a malformed note', async () => {
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => reply({})),
      ledger: createMemoryLedger(),
    });
    const base = (cases[0]?.input ?? {}) as { facts: unknown[]; recipient: object };
    await expect(
      gateway.run(draftOutreach, { userId: 'u1' }, { ...base, facts: base.facts.slice(0, 1) }),
    ).rejects.toThrow();
    await expect(
      gateway.run(
        draftOutreach,
        { userId: 'u1' },
        { ...base, recipient: { ...base.recipient, bucket: 'ceo' } },
      ),
    ).rejects.toThrow();
    expect(DraftOutreachOutput.safeParse({ subject: 's', body: 'b', factIds: [] }).success).toBe(
      false,
    );
    expect(
      DraftOutreachOutput.safeParse({
        subject: 's',
        body: 'x'.repeat(1_201),
        factIds: ['11111111-1111-4111-8111-111111111111'],
      }).success,
    ).toBe(false);
  });
});
