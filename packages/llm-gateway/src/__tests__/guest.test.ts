/** T-863 AC 2 and AC 3: visitors without an account in the gateway, over in-memory stores. */
import { newTraceId } from '@autopilot/observability';
import { createGuestNotice, GUEST_IDLE_SECONDS, MemoryKv, type KvStore } from '@autopilot/kv';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod/v4';
import type { BudgetHold } from '../budget.js';
import { isLlmError, LlmGatewayError } from '../errors.js';
import { createGateway } from '../gateway.js';
import { createGuestPorts, GuestLimits, type GuestPot } from '../guest-budget.js';
import { GUEST_WORDS, guestWordsField, selectGuestWords } from '../guest-words.js';
import { createMemoryLedger } from '../ledger.js';
import { startModelRefused } from '../metrics.js';
import { promptFromText } from '../prompts.js';
import { defineLlmRoute } from '../route.js';
import { allowAllConsent } from '../testing.js';
import { fakeTransport, publicRoute, reply, userRoute, USER_A } from './support.js';

const VERSION = 3;
const base = {
  name: 'classifyIntent',
  prompt: promptFromText('test-guest', 'Fill in the facts.'),
  output: z.strictObject({ title: z.string() }),
  cache: 'none',
  injectionSet: 'extract-requirements.json',
} as const;
const messageRoute = defineLlmRoute({
  ...base,
  guest: 'message',
  fields: { words: guestWordsField('what the visitor looks for') },
});
const resumeRoute = defineLlmRoute({
  ...base,
  guest: 'resume',
  fields: {
    text: { schema: z.string(), source: { derived: 'resume text', cls: 'S2', untrusted: true } },
  },
});
const words = { words: selectGuestWords(['nurse', 'Boston', '$40/hr']) };
const visitor = (n: number, address: string | null = '192.0.2.1') => ({
  guest: { id: `guest-${String(n)}`, address },
});

/** A pot with real arithmetic: what is held or spent counts. */
function memoryPot(): GuestPot & { total: () => number } {
  const open = new Map<string, number>();
  let spent = 0;
  let next = 0;
  const total = () => spent + [...open.values()].reduce((a, b) => a + b, 0);
  const drop = (h: BudgetHold) => Promise.resolve(void open.delete(h.id));
  return {
    total,
    reserve(worst, limit) {
      if (total() + worst > limit) return Promise.resolve(null);
      next += 1;
      open.set(String(next), worst);
      return Promise.resolve({ id: String(next), userId: null });
    },
    settle(h, micros) {
      spent += micros;
      return drop(h);
    },
    release: drop,
  };
}

describe('T-863 visitors in the gateway', () => {
  const kv = () => new MemoryKv();
  let refused: string[];
  beforeEach(() => {
    refused = [];
    vi.spyOn(startModelRefused, 'add').mockImplementation((_n, a) => {
      refused.push(a.outcome);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function rig(
    over: {
      store?: KvStore;
      limits?: Partial<GuestLimits>;
      send?: () => never;
      visitorsMicros?: number;
      answer?: Parameters<typeof reply>[1];
    } = {},
  ) {
    const store = over.store ?? kv();
    const pot = memoryPot();
    const reserve = vi.spyOn(pot, 'reserve');
    const notice = createGuestNotice({ kv: store, version: VERSION });
    const transport = fakeTransport(over.send ?? (() => reply({ title: 'Nurse' }, over.answer)));
    const ledger = createMemoryLedger();
    const cache = { get: vi.fn(() => Promise.resolve(undefined)), set: vi.fn() };
    const requestTrace = newTraceId();
    const gateway = createGateway({
      consent: allowAllConsent(),
      guests: createGuestPorts({
        kv: store,
        pot,
        notice,
        limits: GuestLimits.parse(over.limits ?? {}),
        ...(over.visitorsMicros === undefined ? {} : { visitorsMicros: over.visitorsMicros }),
      }),
      transport,
      ledger,
      cache,
      traceId: () => requestTrace,
      sleep: () => Promise.resolve(),
    });
    return { store, pot, reserve, notice, transport, ledger, cache, gateway, requestTrace };
  }
  const code = (p: Promise<unknown>) =>
    p.then(
      () => 'ok',
      (e: unknown) => (isLlmError(e) ? e.code : String(e)),
    );

  it('T-863 AC 2: without the current notice nothing is read, held or sent', async () => {
    const r = rig();
    const expectNothing = () => {
      expect(r.transport.requests).toHaveLength(0);
      expect(r.reserve).not.toHaveBeenCalled();
      expect(r.cache.get).not.toHaveBeenCalled();
      expect(r.ledger.rows).toHaveLength(0);
    };
    expect(await code(r.gateway.run(messageRoute, visitor(1), words))).toBe('consent_required');
    const old = createGuestNotice({ kv: r.store, version: VERSION - 1 });
    await old.record('guest-1', 'message');
    expect(await code(r.gateway.run(messageRoute, visitor(1), words))).toBe('consent_required');
    // The line under the box does not cover the resume.
    await r.notice.record('guest-1', 'message');
    expect(await code(r.gateway.run(resumeRoute, visitor(1), { text: 'x' }))).toBe(
      'consent_required',
    );
    await r.store.set('guest-notice:guest-1', 'not json', 60);
    expect(await code(r.gateway.run(messageRoute, visitor(1), words))).toBe('consent_unavailable');
    expectNothing();
    expect(refused).toEqual(['notice', 'notice', 'notice', 'unavailable']);
    await r.notice.record('guest-1', 'message');
    expect(await code(r.gateway.run(messageRoute, visitor(1), words))).toBe('ok');
    expect(r.cache.get).not.toHaveBeenCalled();
  });

  it('T-863 AC 2: visitors and users never reach each other’s routes', async () => {
    const r = rig();
    await r.notice.record('guest-1', 'message');
    const { gateway } = r;
    const description = 'job';
    expect(await code(gateway.run(messageRoute, { userId: USER_A }, words))).toBe('input_invalid');
    expect(await code(gateway.run(messageRoute, { userId: null }, words))).toBe('input_invalid');
    expect(await code(gateway.run(publicRoute, visitor(1), { description }))).toBe('input_invalid');
    const facts = { question: 'q', facts: [] };
    expect(await code(gateway.run(userRoute, visitor(1), facts))).toBe('input_invalid');
    const both = { ...visitor(1), userId: USER_A } as never;
    expect(await code(gateway.run(messageRoute, both, words))).toBe('input_invalid');
    const without = createGateway({
      consent: allowAllConsent(),
      transport: r.transport,
      ledger: r.ledger,
    });
    expect(await code(without.run(messageRoute, visitor(1), words))).toBe('input_invalid');
    expect(r.transport.requests).toHaveLength(0);
    expect(r.reserve).not.toHaveBeenCalled();
  });

  it('T-980 AC 3: the visitors pot is the smaller of their own limit and their part of the ceiling', async () => {
    const limitOf = async (over: { limits?: Partial<GuestLimits>; visitorsMicros?: number }) => {
      const r = rig(over);
      await r.notice.record('guest-1', 'message');
      await r.gateway.run(messageRoute, visitor(1), words);
      return r.reserve.mock.calls[0]?.[1];
    };
    // The default $25 is above the $24 part of a $400 ceiling: the part wins.
    expect(await limitOf({ visitorsMicros: 24_000_000 })).toBe(24_000_000);
    // A lower limit of their own still wins, and without a ceiling only the own limit counts.
    expect(await limitOf({ limits: { dailyMicros: 5_000_000 }, visitorsMicros: 24_000_000 })).toBe(
      5_000_000,
    );
    expect(await limitOf({})).toBe(25_000_000);
  });

  it('T-863 AC 3: a visitor gets 12 calls, and after that is refused without a ledger row', async () => {
    const r = rig();
    await r.notice.record('guest-1', 'message');
    for (let i = 0; i < 12; i += 1)
      expect(await code(r.gateway.run(messageRoute, visitor(1), words))).toBe('ok');
    expect(await code(r.gateway.run(messageRoute, visitor(1), words))).toBe('over_budget');
    expect(r.transport.requests).toHaveLength(12);
    expect(r.ledger.rows).toHaveLength(12);
    expect(refused).toEqual(['guest']);
    // The resume is counted by itself: one.
    await r.notice.record('guest-1', 'resume');
    expect(await code(r.gateway.run(resumeRoute, visitor(1), { text: 'x' }))).toBe('ok');
    expect(await code(r.gateway.run(resumeRoute, visitor(1), { text: 'x' }))).toBe('over_budget');
  });

  it('T-863 AC 3: an address has 30 new visitors an hour, and no address has none', async () => {
    const r = rig();
    for (let i = 0; i <= 31; i += 1) await r.notice.record(`guest-${String(i)}`, 'message');
    for (let i = 0; i < 30; i += 1)
      expect(await code(r.gateway.run(messageRoute, visitor(i), words))).toBe('ok');
    expect(await code(r.gateway.run(messageRoute, visitor(30), words))).toBe('over_budget');
    expect(await code(r.gateway.run(messageRoute, visitor(3), words))).toBe('ok');
    expect(await code(r.gateway.run(messageRoute, visitor(30, '192.0.2.9'), words))).toBe('ok');
    expect(await code(r.gateway.run(messageRoute, visitor(31, null), words))).toBe('over_budget');
    expect(refused).toEqual(['address', 'address']);
  });

  it('T-863 AC 3: one address at its daily cap leaves the pot open to another', async () => {
    const r = rig({ limits: { addressMessageCalls: 5, messageCalls: 3, dailyMicros: 25_000_000 } });
    for (let i = 0; i < 5; i += 1) await r.notice.record(`guest-${String(i)}`, 'message');
    const from = async (address: string) => {
      let ok = 0;
      for (let i = 0; i < 4; i += 1)
        for (let n = 0; n < 3; n += 1)
          if ((await code(r.gateway.run(messageRoute, visitor(i, address), words))) === 'ok')
            ok += 1;
      return ok;
    };
    expect(await from('192.0.2.1')).toBe(5);
    expect(new Set(refused)).toEqual(new Set(['address']));
    expect(await code(r.gateway.run(messageRoute, visitor(4, '192.0.2.2'), words))).toBe('ok');
    // The defaults: a full address spends about a tenth of the pot at the usual price of a call.
    const d = GuestLimits.parse({});
    expect(d.addressMessageCalls * 10_000).toBeLessThanOrEqual(d.dailyMicros / 8);
    expect(d.addressResumeCalls * 100_000).toBeLessThanOrEqual(d.dailyMicros / 8);
  });

  it('T-863 AC 3: an empty pot refuses visitors, and zero turns the model off for them', async () => {
    const r = rig({ limits: { dailyMicros: 0 } });
    await r.notice.record('guest-1', 'message');
    expect(await code(r.gateway.run(messageRoute, visitor(1), words))).toBe('over_budget');
    expect(refused).toEqual(['pot']);
    expect(r.transport.requests).toHaveLength(0);
    const ok = await r.gateway
      .run(publicRoute, { userId: null }, { description: 'job' })
      .catch((e: unknown) => e);
    expect(ok).not.toMatchObject({ code: 'over_budget' });
  });

  it('T-863 AC 3: a key store that does not answer means no call', async () => {
    const store = kv();
    const r = rig({ store });
    await r.notice.record('guest-1', 'message');
    vi.spyOn(store, 'hit').mockRejectedValue(new Error('down'));
    expect(await code(r.gateway.run(messageRoute, visitor(1), words))).toBe('budget_unavailable');
    expect(refused).toEqual(['unavailable']);
    expect(r.transport.requests).toHaveLength(0);
  });

  it('T-863 AC 9: the ledger row names neither the visitor, the address nor the request', async () => {
    const r = rig();
    await r.notice.record('guest-1', 'message');
    await r.gateway.run(messageRoute, visitor(1), words);
    const line = JSON.stringify(r.ledger.rows);
    expect(r.ledger.rows[0]).toMatchObject({ userId: null, guest: true, outcome: 'ok' });
    expect(r.ledger.rows[0]?.traceId).toMatch(/^[0-9a-f]{32}$/);
    for (const secret of ['guest-1', '192.0.2.1', r.requestTrace, 'nurse', 'Boston'])
      expect(line).not.toContain(secret);
  });

  it('a call that fails gives its hold back and is retried once', async () => {
    const r = rig({
      send: () => {
        throw new LlmGatewayError('transient', 'network');
      },
    });
    await r.notice.record('guest-1', 'message');
    expect(await code(r.gateway.run(messageRoute, visitor(1), words))).toBe('transient');
    expect(r.transport.requests).toHaveLength(2);
    expect(r.pot.total()).toBe(0);
  });

  it('the notice lives as long as the visitor’s last action, and never comes back once dropped', async () => {
    let now = 1_000_000;
    const store = new MemoryKv(() => now);
    const notice = createGuestNotice({ kv: store, version: VERSION });
    await notice.record('g', 'message');
    await notice.record('g', 'resume');
    now += (GUEST_IDLE_SECONDS - 60) * 1000;
    expect(await notice.touch('g')).toBe(true);
    now += (GUEST_IDLE_SECONDS - 60) * 1000;
    expect(await notice.allows('g', 'message')).toBe(true);
    expect(await notice.allows('g', 'resume')).toBe(true);
    await notice.drop('g');
    expect(await notice.touch('g')).toBe(false);
    expect(await notice.allows('g', 'message')).toBe(false);
  });

  it('the resume line alone does not record that the line under the box was shown', async () => {
    const r = rig();
    await r.notice.record('guest-1', 'resume');
    expect(await r.notice.allows('guest-1', 'resume')).toBe(true);
    expect(await r.notice.allows('guest-1', 'message')).toBe(false);
    await r.notice.record('guest-1', 'message');
    expect(await r.notice.allows('guest-1', 'resume')).toBe(true);
  });

  it('visitors whose calls the model refuses never close the model for users', async () => {
    const r = rig({ answer: { stopReason: 'refusal' } });
    for (let i = 0; i < 20; i += 1) {
      await r.notice.record(`guest-${String(i)}`, 'message');
      const call = r.gateway.run(messageRoute, visitor(i), words);
      expect(await code(call)).toBe('refused');
    }
    const asUser = r.gateway.run(userRoute, { userId: USER_A }, { question: 'q', facts: [] });
    // It reached the model, which refuses everybody here: the breaker would have answered instead.
    expect(await code(asUser)).toBe('refused');
    expect(r.transport.requests).toHaveLength(21);
  });

  it('a message route is built from picked words only, never from a message', async () => {
    const field = (source: object, schema: z.ZodType = z.string()) =>
      ({ ...base, guest: 'message' as const, fields: { text: { schema, source } } }) as never;
    for (const source of [
      { derived: 'the message', cls: 'S2', untrusted: true },
      { derived: 'the message', cls: 'S1' },
      { derived: 'the message', cls: 'S0', untrusted: true },
      { column: 'jobs.description_text' },
    ])
      expect(() => defineLlmRoute(field(source))).toThrow(/must be guest words/);
    expect(() => defineLlmRoute({ ...base, fields: { words: guestWordsField('w') } })).toThrow(
      /must be a guest route/,
    );
    const r = rig();
    await r.notice.record('guest-1', 'message');
    for (const value of [['nurse'], 'nurse', { 0: 'nurse' }, null])
      expect(await code(r.gateway.run(messageRoute, visitor(1), { words: value }))).toBe(
        'input_invalid',
      );
    expect(() => selectGuestWords(['two words'])).toThrow(RangeError);
    expect(() => selectGuestWords(['x'.repeat(GUEST_WORDS.maxLength + 1)])).toThrow(RangeError);
    expect(() => selectGuestWords(Array<string>(GUEST_WORDS.maxWords + 1).fill('a'))).toThrow(
      RangeError,
    );
    for (const w of ['C++', 'C#', '.NET', 'O’Brien', 'São', '€45,000'])
      expect(selectGuestWords([w])).toEqual([w]);
  });
});
