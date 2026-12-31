/** T-847 invitations and T-845 kinds of interview items against real Postgres. */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  findInvitationItem,
  recordInvitation,
  type InvitationFacts,
} from './interview-invitations.js';
import { dismissInterviewItem, insertInterviewItem, setInterviewKind } from './interview-items.js';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-847 and T-845 interview items', () => {
  let tdb: TestDatabase;
  let db: Database;
  const a = randomUUID();
  const b = randomUUID();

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

  describe('T-845: the kind of interview', () => {
    const kindOf = async (id: string) =>
      (
        await tdb.pool.query<{ kind: string | null; kind_source: string | null }>(
          'SELECT kind, kind_source FROM interview_items WHERE id = $1',
          [id],
        )
      ).rows[0];
    const make = async (n: number, kind: 'coding' | null): Promise<string> => {
      const ev = (
        await tdb.pool.query<{ id: string }>(
          "INSERT INTO email_events (user_id, gmail_message_id, category) VALUES ($1, $2, 'interview_scheduling') RETURNING id",
          [a, `kind${String(n)}`],
        )
      ).rows[0]?.id as string;
      return (
        (await withUserTx(db, a, (tx) => insertInterviewItem(tx, { ...item(ev), kind }))) ?? ''
      );
    };

    it('T-845 AC 2: a suggested kind is stored as suggested, and the person can change it', async () => {
      const id = await make(1, 'coding');
      expect(await kindOf(id)).toEqual({ kind: 'coding', kind_source: 'suggested' });
      expect(await withUserTx(db, a, (tx) => setInterviewKind(tx, a, id, 'panel'))).toBe('set');
      expect(await kindOf(id)).toEqual({ kind: 'panel', kind_source: 'chosen' });
    });

    it('no suggestion leaves both columns empty; another person cannot set it; a closed item is left alone', async () => {
      const id = await make(2, null);
      expect(await kindOf(id)).toEqual({ kind: null, kind_source: null });
      expect(await withUserTx(db, b, (tx) => setInterviewKind(tx, b, id, 'case'))).toBe(
        'not_found',
      );
      await withUserTx(db, a, (tx) => dismissInterviewItem(tx, a, id));
      expect(await withUserTx(db, a, (tx) => setInterviewKind(tx, a, id, 'case'))).toBe('closed');
      expect(await kindOf(id)).toEqual({ kind: null, kind_source: null });
    });

    it('refuses a kind the table does not know', async () => {
      const id = await make(3, null);
      await expect(
        tdb.pool.query(
          "UPDATE interview_items SET kind = 'mock', kind_source = 'chosen' WHERE id = $1",
          [id],
        ),
      ).rejects.toThrow(/interview_items_kind_ck/);
      await expect(
        tdb.pool.query("UPDATE interview_items SET kind = 'panel' WHERE id = $1", [id]),
      ).rejects.toThrow(/interview_items_kind_source_ck/);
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
