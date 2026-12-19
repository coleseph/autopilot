/**
 * T-711 part 2: a slow handler holds one slot and never delays other topics; its lease is extended
 * so no other worker delivers it twice; per-topic and per-user limits hand rows back unrun.
 */
import { randomUUID } from 'node:crypto';
import { createDataAccess, type DataAccess } from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createOutboxDispatcher, type DrainLog, type OutboxHandlers } from './dispatcher.js';

const quiet: DrainLog = { error: () => undefined };
const sleep = (ms: number) =>
  new Promise<void>((r) => {
    setTimeout(r, ms);
  });

function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((r) => {
    open = r;
  });
  return { opened, open };
}

describe.skipIf(DATABASE_URL === undefined)('T-711 outbox dispatcher concurrency', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const alice = randomUUID();
  const bob = randomUUID();

  const ghost = async (user: string) => {
    const key = `ghost:${randomUUID()}`;
    await tdb.pool.query(
      "INSERT INTO outbox (user_id, topic, payload, idempotency_key, status, available_at) VALUES ($1, 'workflow.ghost_timer', $2, $3, 'pending', now())",
      [user, JSON.stringify({ applicationId: randomUUID(), userId: user, days: 7 }), key],
    );
    return key;
  };
  const agentRun = async (user: string) => {
    const key = `agent:${randomUUID()}`;
    await tdb.pool.query(
      "INSERT INTO outbox (user_id, topic, payload, idempotency_key, status, available_at) VALUES ($1, 'workflow.agent_run', $2, $3, 'pending', now())",
      [user, JSON.stringify({ userId: user, agentType: 'outreach', requestedAtMs: 1 }), key],
    );
    return key;
  };
  const row = async (key: string) =>
    (
      await tdb.pool.query<{ status: string; attempts: number }>(
        'SELECT status, attempts FROM outbox WHERE idempotency_key = $1',
        [key],
      )
    ).rows[0];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = createDataAccess({
      connectionString: new URL(`/${tdb.name}`, DATABASE_URL).href,
      max: 8,
    });
    for (const u of [alice, bob])
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        u,
        `w_${u}`,
        `${u}@x.test`,
      ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM outbox');
  });

  it('a blocked handler does not delay another topic; its topic waits its turn unrun (AC 3)', async () => {
    const slow = gate();
    const seen: string[] = [];
    const handlers: OutboxHandlers = {
      'workflow.ghost_timer': async (m) => {
        seen.push(m.idempotencyKey);
        await slow.opened;
      },
      'workflow.agent_run': (m) => {
        seen.push(m.idempotencyKey);
        return Promise.resolve();
      },
    };
    const d = createOutboxDispatcher(data, handlers, {
      concurrency: 4,
      perTopic: 1,
      perUser: 4,
      log: quiet,
    });
    const g1 = await ghost(alice);
    const g2 = await ghost(bob);
    const a1 = await agentRun(bob);
    expect(await d.pump()).toBe(2);
    await sleep(100);
    // The other topic is delivered while the slow one is still blocked.
    expect((await row(a1))?.status).toBe('delivered');
    const [first, second] = seen.includes(g1) ? [g1, g2] : [g2, g1];
    expect((await row(first))?.status).toBe('pending');
    // Handed back unrun: no attempt counted.
    expect(await row(second)).toEqual({ status: 'pending', attempts: 0 });
    slow.open();
    await d.settled();
    expect((await row(first))?.status).toBe('delivered');
  });

  it('a per-user limit keeps one user from taking every slot', async () => {
    const handlers: OutboxHandlers = {
      'workflow.ghost_timer': () => sleep(50),
      'workflow.agent_run': () => sleep(50),
    };
    const d = createOutboxDispatcher(data, handlers, {
      concurrency: 8,
      perTopic: 8,
      perUser: 1,
      log: quiet,
    });
    await ghost(alice);
    await agentRun(alice);
    await ghost(bob);
    expect(await d.pump()).toBe(2);
    await d.settled();
    const left = await tdb.pool.query<{ user_id: string; attempts: number }>(
      "SELECT user_id, attempts FROM outbox WHERE status = 'pending'",
    );
    expect(left.rows).toEqual([{ user_id: alice, attempts: 0 }]);
  });

  it('a handler that outlives its lease is extended, not re-leased: delivered once (AC 3)', async () => {
    let calls = 0;
    const handlers: OutboxHandlers = {
      'workflow.ghost_timer': async () => {
        calls += 1;
        await sleep(3500);
      },
    };
    const one = createOutboxDispatcher(data, handlers, { leaseSeconds: 1, log: quiet });
    const other = createOutboxDispatcher(data, handlers, { leaseSeconds: 1, log: quiet });
    const key = await ghost(alice);
    expect(await one.pump()).toBe(1);
    // Another worker keeps polling well past the 1 s lease.
    for (let i = 0; i < 15; i += 1) {
      expect(await other.pump()).toBe(0);
      await sleep(200);
    }
    await one.settled();
    expect(calls).toBe(1);
    expect(await row(key)).toEqual({ status: 'delivered', attempts: 1 });
  });

  it('never runs more than `concurrency` handlers at once', async () => {
    let now = 0;
    let peak = 0;
    const handlers: OutboxHandlers = {
      'workflow.ghost_timer': async () => {
        now += 1;
        peak = Math.max(peak, now);
        await sleep(30);
        now -= 1;
      },
    };
    const users = Array.from({ length: 6 }, () => randomUUID());
    for (const u of users) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        u,
        `w_${u}`,
        `${u}@x.test`,
      ]);
      await ghost(u);
    }
    const d = createOutboxDispatcher(data, handlers, {
      concurrency: 3,
      perTopic: 6,
      perUser: 1,
      log: quiet,
    });
    while (d.stats().delivered < 6) {
      await d.pump();
      await sleep(10);
    }
    await d.settled();
    expect(peak).toBe(3);
  });
});
