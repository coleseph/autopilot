/** T-506 interview queue repository against real Postgres: idempotent per email, RLS, status moves. */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  dismissInterviewItem,
  insertInterviewItem,
  interviewItemOwned,
  listInterviewItems,
  markInterviewScheduled,
  markInterviewThankYouSent,
  userTimeZone,
} from './interview-items.js';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-506 interview items', () => {
  let tdb: TestDatabase;
  let db: Database;
  const a = randomUUID();
  const b = randomUUID();
  const events: string[] = [];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    for (let i = 0; i < 3; i++) {
      const r = await tdb.pool.query<{ id: string }>(
        "INSERT INTO email_events (user_id, gmail_message_id, category) VALUES ($1, $2, 'interview_scheduling') RETURNING id",
        [a, `m${String(i)}`],
      );
      events.push(r.rows[0]?.id ?? '');
    }
  });
  afterAll(async () => {
    await tdb.drop();
  });

  const item = (emailEventId: string, over: object = {}) => ({
    userId: a,
    emailEventId,
    applicationId: null,
    schedulingUrl: 'https://calendly.com/x/30min',
    provider: 'calendly' as const,
    senderVerified: true,
    replyBy: new Date('2026-12-22T23:59:59Z'),
    trace: testTraceOrigin(),
    ...over,
  });

  it('creates one item per email, and a repeat is a no-op', async () => {
    const first = await withUserTx(db, a, (tx) => insertInterviewItem(tx, item(events[0] ?? '')));
    expect(first).not.toBeNull();
    const again = await withUserTx(db, a, (tx) => insertInterviewItem(tx, item(events[0] ?? '')));
    expect(again).toBeNull();
    const list = await withUserTx(db, a, (tx) => listInterviewItems(tx, a));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      status: 'to_schedule',
      provider: 'calendly',
      senderVerified: true,
    });
  });

  it('rejects a user writing for another user, and hides items from other users', async () => {
    await expect(
      withUserTx(db, b, (tx) => insertInterviewItem(tx, item(events[1] ?? ''))),
    ).rejects.toThrow();
    const id = (await withUserTx(db, a, (tx) => listInterviewItems(tx, a)))[0]?.id ?? '';
    expect(await withUserTx(db, b, (tx) => listInterviewItems(tx, b))).toEqual([]);
    expect(await withUserTx(db, b, (tx) => interviewItemOwned(tx, b, id))).toBe(false);
    expect(await withUserTx(db, b, (tx) => markInterviewScheduled(tx, b, id, new Date()))).toBe(
      false,
    );
    expect(await withUserTx(db, b, (tx) => dismissInterviewItem(tx, b, id))).toBe(false);
  });

  it('moves to_schedule -> scheduled -> done and leaves the list when done', async () => {
    const id = (await withUserTx(db, a, (tx) => listInterviewItems(tx, a)))[0]?.id ?? '';
    // Thank-you before scheduling is refused.
    expect(await withUserTx(db, a, (tx) => markInterviewThankYouSent(tx, a, id, new Date()))).toBe(
      false,
    );
    const when = new Date('2026-12-30T15:00:00Z');
    expect(await withUserTx(db, a, (tx) => markInterviewScheduled(tx, a, id, when))).toBe(true);
    const [row] = await withUserTx(db, a, (tx) => listInterviewItems(tx, a));
    expect(row).toMatchObject({ status: 'scheduled', scheduledAt: when });
    expect(await withUserTx(db, a, (tx) => markInterviewThankYouSent(tx, a, id, new Date()))).toBe(
      true,
    );
    expect(await withUserTx(db, a, (tx) => listInterviewItems(tx, a))).toEqual([]);
    expect(await withUserTx(db, a, (tx) => dismissInterviewItem(tx, a, id))).toBe(false);
  });

  it('dismiss removes an open item; the status check rejects unknown values', async () => {
    const id = await withUserTx(db, a, (tx) => insertInterviewItem(tx, item(events[2] ?? '')));
    expect(await withUserTx(db, a, (tx) => dismissInterviewItem(tx, a, id ?? ''))).toBe(true);
    await expect(
      tdb.pool.query("UPDATE interview_items SET status = 'bogus' WHERE id = $1", [id]),
    ).rejects.toThrow(/status_ck/);
  });

  it("reads only the caller's saved time zone (T-847)", async () => {
    expect(await withUserTx(db, a, (tx) => userTimeZone(tx, a))).toBeNull();
    await tdb.pool.query(
      "INSERT INTO user_settings (user_id, timezone) VALUES ($1, 'America/Los_Angeles')",
      [a],
    );
    expect(await withUserTx(db, a, (tx) => userTimeZone(tx, a))).toBe('America/Los_Angeles');
    // Another user's tx cannot read it, even naming the id.
    expect(await withUserTx(db, b, (tx) => userTimeZone(tx, a))).toBeNull();
  });
});
