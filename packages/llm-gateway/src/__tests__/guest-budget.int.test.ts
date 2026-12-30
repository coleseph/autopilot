/**
 * T-863 AC 3 on real Postgres, as the API's login: visitors share one pot that 20 calls at once cannot
 * pass, and a user's budget is another row. (Who may use the pot: packages/db llm-guest.int.test.ts.)
 */
import { MemoryKv } from '@autopilot/kv';
import { currentOrigin } from '@autopilot/observability';
import { originIt } from '@autopilot/observability/testing';
import type { DataAccessHandle } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import * as z from 'zod/v4';
import { createDbBudget } from '../db-budget.js';
import { createDbLedger } from '../db-ledger.js';
import { ZERO } from '../gateway-runtime.js';
import { isLlmError } from '../errors.js';
import { createGateway, type Gateway } from '../gateway.js';
import {
  createDbGuestPot,
  createGuestNotice,
  createGuestPorts,
  GuestLimits,
} from '../guest-budget.js';
import { guestWordsField, selectGuestWords } from '../guest-words.js';
import { promptFromText } from '../prompts.js';
import { defineLlmRoute } from '../route.js';
import { allowAllConsent } from '../testing.js';
import { fakeTransport, reply, userRoute, USER_A } from './support.js';

const it = originIt(vitestIt);
const route = defineLlmRoute({
  name: 'classifyIntent',
  prompt: promptFromText('test-guest', 'Fill in the facts.'),
  output: z.strictObject({ answer: z.string() }),
  cache: 'none',
  injectionSet: 'extract-requirements.json',
  guest: 'message',
  maxTokens: 256,
  fields: { words: guestWordsField('what the visitor looks for') },
});
const input = { words: selectGuestWords(['nurse']) };

describe.skipIf(DATABASE_URL === undefined)('T-863 the visitors’ pot', () => {
  let tdb: TestDatabase;
  let api: DataAccessHandle;
  const q = async <T extends Record<string, unknown>>(text: string) =>
    (await tdb.pool.query<T>(text)).rows;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    api = await loginDataAccess(tdb, 'app', { max: 6 });
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'wos_a', 'a@x.test')",
      [USER_A],
    );
  });
  afterAll(async () => {
    await api.close();
    await tdb.drop();
  });
  beforeEach(() => q('TRUNCATE llm_reservations, llm_spend_days, llm_calls'));

  async function gateway(dailyMicros: number, hold?: Promise<void>): Promise<Gateway> {
    const kv = new MemoryKv();
    const notice = createGuestNotice({ kv, version: 1 });
    for (let i = 0; i < 20; i += 1) await notice.record(`g${String(i)}`, 'message');
    const limits = GuestLimits.parse({ dailyMicros });
    const ports = createGuestPorts({ kv, notice, limits, pot: createDbGuestPot(api) });
    return createGateway({
      consent: allowAllConsent(),
      guests: { ...ports, limiter: { run: (fn) => fn(), inFlight: () => 0 } },
      budget: createDbBudget(api),
      ledger: createDbLedger(api),
      transport: fakeTransport(async (req) => {
        if (req.route === route.name) await hold;
        return reply({ answer: 'x' }, { usage: { ...ZERO, inputTokens: 40, outputTokens: 20 } });
      }),
    });
  }
  const guest = (n: number) => ({ guest: { id: `g${String(n)}`, address: '192.0.2.1' } });

  it('T-863 AC 3: 20 calls at once never pass the pot, and a user is not touched by it', async () => {
    const probe = await gateway(25_000_000);
    await probe.run(route, guest(0), input);
    const [row] = await q<{ worst: string }>('SELECT worst_micros AS worst FROM llm_reservations');
    const worst = Number(row?.worst);
    await q('TRUNCATE llm_reservations, llm_spend_days, llm_calls');

    let open: () => void = () => undefined;
    const g = await gateway(worst * 3, new Promise<void>((r) => (open = r)));
    const calls = Array.from({ length: 20 }, (_, i) =>
      g.run(route, guest(i), input).then(
        () => 'ok',
        (e: unknown) => (isLlmError(e) ? e.code : String(e)),
      ),
    );
    await expect
      .poll(async () => (await q('SELECT 1 FROM llm_reservations')).length, { timeout: 20_000 })
      .toBe(3);
    // The pot is empty for visitors, and a user in the same process is served.
    const facts = { question: 'q', facts: ['f'] };
    await expect(g.run(userRoute, { userId: USER_A }, facts)).resolves.toMatchObject({
      output: { answer: 'x' },
    });
    open();
    const out = await Promise.all(calls);
    expect(out.filter((o) => o === 'ok')).toHaveLength(3);
    expect(out.filter((o) => o === 'over_budget')).toHaveLength(17);
    const days = await q<{ route: string; spent: string }>(
      'SELECT route, spent_micros AS spent FROM llm_spend_days WHERE user_id IS NULL ORDER BY route',
    );
    expect(days.map((d) => d.route)).toEqual(['answerFreeText', 'guest_all']);
    expect(Number(days[1]?.spent)).toBeLessThanOrEqual(worst * 3);
  }, 60_000);

  it('T-863 AC 9: no row of a visitor’s call carries the visitor, the address or the request id', async () => {
    const g = await gateway(25_000_000);
    const { traceId } = currentOrigin();
    await g.run(route, guest(7), input);
    const rows = await q<{ line: string }>(
      `SELECT row_to_json(c)::text AS line FROM llm_calls c
       UNION ALL SELECT row_to_json(r)::text FROM llm_reservations r
       UNION ALL SELECT row_to_json(a)::text FROM audit_events a WHERE a.target_id = 'llm_guest'`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const { line } of rows)
      for (const secret of ['"g7"', '192.0.2.1', traceId, 'nurse'])
        expect(line).not.toContain(secret);
    expect(await q('SELECT 1 FROM llm_calls WHERE user_id IS NULL')).toHaveLength(1);
  });
});
