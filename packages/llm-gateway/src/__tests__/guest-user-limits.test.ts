/** T-980 AC 5 and W3's condition: a visitor's call never reads a plan; it keeps its own budget. */
import { createGuestNotice, MemoryKv } from '@autopilot/kv';
import { describe, expect, it, vi } from 'vitest';
import * as z from 'zod/v4';
import { createGateway } from '../gateway.js';
import { createGuestPorts, GuestLimits, type GuestPot } from '../guest-budget.js';
import { guestWordsField, selectGuestWords } from '../guest-words.js';
import { createMemoryLedger } from '../ledger.js';
import { promptFromText } from '../prompts.js';
import { defineLlmRoute } from '../route.js';
import { allowAllConsent } from '../testing.js';
import { fakeTransport, reply } from './support.js';

const route = defineLlmRoute({
  name: 'classifyIntent',
  prompt: promptFromText('test-guest', 'Fill in the facts.'),
  output: z.strictObject({ title: z.string() }),
  cache: 'none',
  injectionSet: 'extract-requirements.json',
  guest: 'message',
  fields: { words: guestWordsField('what the visitor looks for') },
});

describe('a visitor never reads a plan (T-980 AC 5)', () => {
  it('holds the visitor against the visitors pot and never asks for the plan limits', async () => {
    const kv = new MemoryKv();
    const held: number[] = [];
    const pot: GuestPot = {
      reserve: (worst) => {
        held.push(worst);
        return Promise.resolve({ id: 'h1', userId: null });
      },
      settle: () => Promise.resolve(),
      release: () => Promise.resolve(),
    };
    const notice = createGuestNotice({ kv, version: 3 });
    await notice.record('guest-1', 'message');
    const forUser = vi.fn(() => Promise.reject(new Error('a visitor has no plan')));
    const gateway = createGateway({
      consent: allowAllConsent(),
      guests: createGuestPorts({ kv, pot, notice, limits: GuestLimits.parse({}) }),
      userLimits: { forUser },
      transport: fakeTransport(() => reply({ title: 'Nurse' })),
      ledger: createMemoryLedger(),
      sleep: () => Promise.resolve(),
    });
    const out = await gateway.run(
      route,
      { guest: { id: 'guest-1', address: '192.0.2.1' } },
      { words: selectGuestWords(['nurse', 'Boston']) },
    );
    expect(out.output).toEqual({ title: 'Nurse' });
    expect(held).toHaveLength(1);
    expect(forUser).not.toHaveBeenCalled();
  });
});
