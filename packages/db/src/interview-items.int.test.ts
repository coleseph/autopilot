/** T-506 interview queue repository against real Postgres: idempotent per email, RLS, status moves. */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  dismissInterviewItem,
  insertInterviewItem,
  findInvitationItem,
  interviewItemOwned,
  recordInvitation,
  type InvitationFacts,
  linkInterviewItem,
  listInterviewItems,
  markInterviewScheduled,
  markInterviewThankYouSent,
  userTimeZone,
} from './interview-items.js';
import { sql } from 'drizzle-orm';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
  TEST_TERMS_FLAGS,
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

  describe('T-847 AC 1: link an item to an application by hand', () => {
    const one = async (text: string, values: unknown[] = []) =>
      (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id as string;
    let jobId = '';
    const app = async (owner: string): Promise<string> =>
      one(
        "INSERT INTO applications (user_id, job_id, ats, state) VALUES ($1, $2, 'greenhouse', 'queued') RETURNING id",
        [owner, jobId],
      );
    const outbox = async (itemId: string): Promise<string[]> =>
      (
        await tdb.pool.query<{ idempotency_key: string }>(
          "SELECT idempotency_key FROM outbox WHERE topic = 'workflow.prep_pack' AND payload->>'interviewItemId' = $1 ORDER BY idempotency_key",
          [itemId],
        )
      ).rows.map((r) => r.idempotency_key);
    const newItem = async (n: number): Promise<string> => {
      const ev = await one(
        "INSERT INTO email_events (user_id, gmail_message_id, category) VALUES ($1, $2, 'interview_scheduling') RETURNING id",
        [a, `link${String(n)}`],
      );
      return (await withUserTx(db, a, (tx) => insertInterviewItem(tx, item(ev)))) ?? '';
    };

    beforeAll(async () => {
      const company = await one(
        "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
      );
      jobId = await one(
        "INSERT INTO jobs (title, company_id, terms_flags, content_hash) VALUES ('Engineer', $1, $2::jsonb, 'h-link') RETURNING id",
        [company, JSON.stringify(TEST_TERMS_FLAGS)],
      );
    });

    it('links an unlinked item and starts its prep pack once', async () => {
      const id = await newItem(1);
      const appId = await app(a);
      expect(await outbox(id)).toEqual([]);
      expect(
        await withUserTx(db, a, (tx) => linkInterviewItem(tx, a, id, appId, testTraceOrigin())),
      ).toBe('linked');
      const row = (await withUserTx(db, a, (tx) => listInterviewItems(tx, a))).find(
        (r) => r.id === id,
      );
      expect(row?.applicationId).toBe(appId);
      expect(await outbox(id)).toEqual([`prep_pack:${id}:link:${appId}`]);
      // Linking the same application again starts nothing new.
      expect(
        await withUserTx(db, a, (tx) => linkInterviewItem(tx, a, id, appId, testTraceOrigin())),
      ).toBe('linked');
      expect(await outbox(id)).toHaveLength(1);
    });

    it("never links to another person's application or item, and says the same for both", async () => {
      const id = await newItem(2);
      const theirs = await app(b);
      expect(
        await withUserTx(db, a, (tx) => linkInterviewItem(tx, a, id, theirs, testTraceOrigin())),
      ).toBe('not_found');
      const mine = await app(a);
      expect(
        await withUserTx(db, b, (tx) => linkInterviewItem(tx, b, id, theirs, testTraceOrigin())),
      ).toBe('not_found');
      expect(
        await withUserTx(db, a, (tx) =>
          linkInterviewItem(tx, a, randomUUID(), mine, testTraceOrigin()),
        ),
      ).toBe('not_found');
      const row = (await withUserTx(db, a, (tx) => listInterviewItems(tx, a))).find(
        (r) => r.id === id,
      );
      expect(row?.applicationId).toBeNull();
      expect(await outbox(id)).toEqual([]);
    });

    it('lets the person correct a wrong link, and refuses a closed item', async () => {
      const id = await newItem(3);
      const first = await app(a);
      const second = await app(a);
      await withUserTx(db, a, (tx) => linkInterviewItem(tx, a, id, first, testTraceOrigin()));
      expect(
        await withUserTx(db, a, (tx) => linkInterviewItem(tx, a, id, second, testTraceOrigin())),
      ).toBe('linked');
      expect(await outbox(id)).toHaveLength(2);
      await withUserTx(db, a, (tx) => dismissInterviewItem(tx, a, id));
      expect(
        await withUserTx(db, a, (tx) => linkInterviewItem(tx, a, id, first, testTraceOrigin())),
      ).toBe('closed');
    });
  });

  describe('T-847 AC 3: a moved or cancelled invitation updates the one item', () => {
    const inv = (over: Partial<InvitationFacts> = {}): InvitationFacts => ({
      uid: 'evt-1@cal.example',
      sequence: 0,
      cancelled: false,
      startsAt: new Date('2026-12-30T17:00:00Z'),
      endsAt: new Date('2026-12-30T17:45:00Z'),
      timeZone: 'America/Los_Angeles',
      location: 'https://meet.google.com/abc-defg-hij',
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      format: 'video',
      interviewers: ['Dana Recruiter'],
      organizer: 'dana@acme.example',
      authenticated: true,
      ...over,
    });
    const count = async (table: string): Promise<number> =>
      Number(
        (
          await tdb.pool.query<{ count: string }>(
            `SELECT count(*) FROM ${table} WHERE user_id = $1`,
            [a],
          )
        ).rows[0]?.count,
      );
    const itemRow = async (
      id: string,
    ): Promise<{ status: string; scheduled_at: Date | null; cancelled_at: Date | null }> => {
      const r = await tdb.pool.query<{
        status: string;
        scheduled_at: Date | null;
        cancelled_at: Date | null;
      }>('SELECT status, scheduled_at, cancelled_at FROM interview_items WHERE id = $1', [id]);
      return r.rows[0] ?? { status: '', scheduled_at: null, cancelled_at: null };
    };
    const newItem = async (n: number): Promise<string> => {
      const ev = (
        await tdb.pool.query<{ id: string }>(
          "INSERT INTO email_events (user_id, gmail_message_id, category) VALUES ($1, $2, 'interview_scheduling') RETURNING id",
          [a, `inv${String(n)}`],
        )
      ).rows[0]?.id as string;
      return (await withUserTx(db, a, (tx) => insertInterviewItem(tx, item(ev)))) ?? '';
    };

    it('stores the details, moves the item to the invited time and finds it again by UID', async () => {
      const id = await newItem(1);
      expect(await withUserTx(db, a, (tx) => recordInvitation(tx, a, id, inv()))).toBe('recorded');
      expect((await itemRow(id)).scheduled_at).toEqual(new Date('2026-12-30T17:00:00Z'));
      expect((await itemRow(id)).status).toBe('scheduled');
      expect(
        await withUserTx(db, a, (tx) => findInvitationItem(tx, a, 'evt-1@cal.example')),
      ).toEqual({
        itemId: id,
        sequence: 0,
      });
      expect(
        await withUserTx(db, b, (tx) => findInvitationItem(tx, b, 'evt-1@cal.example')),
      ).toBeNull();
    });

    it('a rescheduled invitation changes the same item and adds no second one', async () => {
      const id =
        (await withUserTx(db, a, (tx) => findInvitationItem(tx, a, 'evt-1@cal.example')))?.itemId ??
        '';
      const items = await count('interview_items');
      const moved = inv({
        sequence: 1,
        startsAt: new Date('2026-12-31T19:00:00Z'),
        location: 'Room 4',
      });
      expect(await withUserTx(db, a, (tx) => recordInvitation(tx, a, id, moved))).toBe('recorded');
      expect(await count('interview_items')).toBe(items);
      expect(await count('interview_invitations')).toBe(1);
      expect((await itemRow(id)).scheduled_at).toEqual(new Date('2026-12-31T19:00:00Z'));
      // An older message arriving late changes nothing.
      expect(
        await withUserTx(db, a, (tx) => recordInvitation(tx, a, id, inv({ sequence: 0 }))),
      ).toBe('stale');
      expect((await itemRow(id)).scheduled_at).toEqual(new Date('2026-12-31T19:00:00Z'));
    });

    it('a cancellation marks the item, keeps it, and a later higher invitation revives it', async () => {
      const id =
        (await withUserTx(db, a, (tx) => findInvitationItem(tx, a, 'evt-1@cal.example')))?.itemId ??
        '';
      expect(
        await withUserTx(db, a, (tx) =>
          recordInvitation(tx, a, id, inv({ sequence: 2, cancelled: true })),
        ),
      ).toBe('cancelled');
      expect((await itemRow(id)).cancelled_at).not.toBeNull();
      expect((await itemRow(id)).status).toBe('scheduled');
      await withUserTx(db, a, (tx) =>
        recordInvitation(
          tx,
          a,
          id,
          inv({ sequence: 3, startsAt: new Date('2027-01-05T17:00:00Z') }),
        ),
      );
      expect((await itemRow(id)).cancelled_at).toBeNull();
      expect((await itemRow(id)).scheduled_at).toEqual(new Date('2027-01-05T17:00:00Z'));
    });

    it('an unauthenticated or foreign-organizer cancel or move changes nothing (T-847 AC 3)', async () => {
      const id = await newItem(7);
      const uid = 'evt-forged@cal.example';
      await withUserTx(db, a, (tx) => recordInvitation(tx, a, id, inv({ uid })));
      const before = await itemRow(id);
      const forged = [
        inv({ uid, sequence: 5, cancelled: true, authenticated: false }),
        inv({ uid, sequence: 5, cancelled: true, organizer: 'evil@phish.example' }),
        inv({ uid, sequence: 5, cancelled: true, organizer: null }),
        inv({ uid, sequence: 5, startsAt: new Date('2027-02-01T10:00:00Z'), authenticated: false }),
        inv({
          uid,
          sequence: 5,
          startsAt: new Date('2027-02-01T10:00:00Z'),
          organizer: 'e@x.example',
        }),
      ];
      for (const f of forged)
        expect(await withUserTx(db, a, (tx) => recordInvitation(tx, a, id, f))).toBe('rejected');
      expect(await itemRow(id)).toEqual(before);
      // The stored sequence did not move either: the real organizer's next change still applies.
      expect(
        await withUserTx(db, a, (tx) =>
          recordInvitation(tx, a, id, inv({ uid, sequence: 1, cancelled: true })),
        ),
      ).toBe('cancelled');
      // The address itself is never stored.
      const dump = await tdb.pool.query<{ t: string }>(
        'SELECT interview_invitations::text AS t FROM interview_invitations WHERE ical_uid = $1',
        [uid],
      );
      expect(dump.rows[0]?.t).not.toContain('dana@acme.example');
    });

    it('does not reopen an item the person closed, and keeps invitations per person', async () => {
      const id = await newItem(2);
      await withUserTx(db, a, (tx) => dismissInterviewItem(tx, a, id));
      await withUserTx(db, a, (tx) =>
        recordInvitation(tx, a, id, inv({ uid: 'evt-2@cal.example' })),
      );
      expect((await itemRow(id)).status).toBe('dismissed');
      expect((await itemRow(id)).scheduled_at).toBeNull();
      // The other person cannot see or write these rows.
      expect(
        await withUserTx(db, b, (tx) => findInvitationItem(tx, b, 'evt-2@cal.example')),
      ).toBeNull();
      const seen = await withUserTx(
        db,
        b,
        async (tx) => (await tx.execute(sql`SELECT 1 FROM interview_invitations`)).rows.length,
      );
      expect(seen).toBe(0);
    });
  });
});
