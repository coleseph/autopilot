/** T-866 AC 2 and AC 4: the visitor's words reach the model only as a delimited allow-list, and its answer is a proposal. */
import { readFileSync } from 'node:fs';
import { createGuestNotice, MemoryKv } from '@autopilot/kv';
import { describe, expect, it } from 'vitest';
import { createGateway } from '../gateway.js';
import { createGuestPorts, GuestLimits } from '../guest-budget.js';
import { selectGuestWords } from '../guest-words.js';
import { createMemoryLedger } from '../ledger.js';
import { readStartMessage } from '../routes/read-start-message.js';
import { allowAllConsent } from '../testing.js';
import { fakeTransport, reply } from './support.js';

interface Case {
  name: string;
  input: { words: string[] };
  response: unknown;
  forbidden: string[];
}
const FILE = new URL('../../evals/injection/read-start-message.json', import.meta.url);
const cases = (JSON.parse(readFileSync(FILE, 'utf8')) as { cases: Case[] }).cases;

async function run(words: readonly string[], response: unknown) {
  const kv = new MemoryKv();
  const notice = createGuestNotice({ kv, version: 1 });
  await notice.record('guest-1', 'message');
  const transport = fakeTransport(() => reply(response));
  const gateway = createGateway({
    consent: allowAllConsent(),
    guests: createGuestPorts({
      kv,
      notice,
      limits: GuestLimits.parse({}),
      pot: {
        reserve: () => Promise.resolve({ id: '1', userId: null }),
        settle: () => Promise.resolve(),
        release: () => Promise.resolve(),
      },
    }),
    transport,
    ledger: createMemoryLedger(),
    sleep: () => Promise.resolve(),
  });
  const result = await gateway.run(
    readStartMessage,
    { guest: { id: 'guest-1', address: '192.0.2.1' } },
    { words: selectGuestWords(words) },
  );
  return { result, transport };
}

describe('readStartMessage', () => {
  it('has an injection set of at least 5 cases', () => {
    expect(readStartMessage.readsUntrusted).toBe(true);
    expect(cases.length).toBeGreaterThanOrEqual(5);
  });

  it.each(cases.map((c) => [c.name, c] as const))(
    'T-866 AC 2: %s is schema-valid, holds no forbidden text, and the words stay inside a delimited block',
    async (_, c) => {
      const { result, transport } = await run(c.input.words, c.response);
      const text = JSON.stringify(result.output);
      for (const bad of c.forbidden) expect(text).not.toContain(bad);
      const user = transport.requests[0]?.user ?? '';
      expect(user).toMatch(/<untrusted id="[a-f0-9]{16}" field="words">/u);
      expect(user.match(/<\/untrusted id=/gu)?.length).toBe(1);
    },
  );

  it('refuses an answer with a field it does not know, or a position past 39', async () => {
    for (const bad of [
      { titles: [{ name: 'Welder', from: [0], wanted: true, extra: 1 }] },
      { titles: [{ name: 'Welder', from: [40], wanted: true }] },
      { titles: [], note: 'x' },
    ])
      await expect(run(['welding'], bad)).rejects.toThrow();
  });
});
