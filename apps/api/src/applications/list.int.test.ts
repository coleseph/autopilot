/**
 * T-707 on real Postgres: keyset pagination (50 a page, stable across rows that share a timestamp),
 * filters, isolation between users, and the detail view's timeline, emails and strength parts.
 */
import { InvalidCursorError, createDataAccess, type DataAccess } from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplicationsService } from './service';

describe.skipIf(DATABASE_URL === undefined)('T-707 applications list and detail', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  const svc = createApplicationsService();
  let detailId = '';
  let foreignId = '';
  let profileA = '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = createDataAccess({
      connectionString: new URL(`/${tdb.name}`, DATABASE_URL).href,
      max: 4,
    });
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `w_${n}${id.slice(0, 4)}`,
        `${n}@example.test`,
      ]);
    }
    profileA = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO profiles (user_id, name) VALUES ($1, 'Backend') RETURNING id",
        [a],
      )
    ).rows[0]?.id as string;
    // 120 applications for A, all with the same updated_at, so only the id breaks ties.
    await tdb.pool.query(
      `INSERT INTO applications (user_id, profile_id, state, lane, ats, created_at, updated_at)
       SELECT $1, $2, CASE WHEN g % 4 = 0 THEN 'matched' ELSE 'queued' END, 'one_tap', 'greenhouse',
              '2026-12-01T00:00:00Z', '2026-12-01T00:00:00.123456Z'
         FROM generate_series(1, 120) g`,
      [a, profileA],
    );
    detailId = (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO applications (user_id, profile_id, state, lane, ats, updated_at)
         VALUES ($1, $2, 'queued', 'auto', 'lever', '2026-12-05T00:00:00Z') RETURNING id`,
        [a, profileA],
      )
    ).rows[0]?.id as string;
    foreignId = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO applications (user_id, state, ats) VALUES ($1, 'queued', 'lever') RETURNING id",
        [b],
      )
    ).rows[0]?.id as string;
    await tdb.pool.query(
      `INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor)
       VALUES ($1,$2,NULL,'queued','create','system:test'),
              ($1,$2,'queued','interview_requested','email','user:${a}')`,
      [a, detailId],
    );
    await tdb.pool.query(
      `INSERT INTO email_events (user_id, gmail_message_id, category, linked_application_id, received_at)
       VALUES ($1,'m1','interview_request',$2,'2026-12-04T10:00:00Z')`,
      [a, detailId],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  const all = async (filter: { profileId?: string; state?: 'queued' | 'matched' } = {}) => {
    const seen: string[] = [];
    const pages: number[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const page = await data.withUserTx(a, (tx) =>
        svc.list(tx, a, { ...filter, ...(cursor === undefined ? {} : { cursor }) }),
      );
      pages.push(page.items.length);
      seen.push(...page.items.map((x) => x.id));
      if (page.nextCursor === null) return { seen, pages };
      cursor = page.nextCursor;
    }
    throw new Error('did not end');
  };

  it('pages 50 at a time with no repeats or gaps, even when every row shares a timestamp', async () => {
    const { seen, pages } = await all();
    expect(pages).toEqual([50, 50, 21]);
    expect(seen).toHaveLength(121);
    expect(new Set(seen).size).toBe(121);
    expect(seen[0]).toBe(detailId); // newest first
  });

  it('reports the total across pages, not the page', async () => {
    const first = await data.withUserTx(a, (tx) => svc.list(tx, a, {}));
    expect(first.total).toBe(121);
    expect(first.items).toHaveLength(50);
  });

  it('filters by state and by profile', async () => {
    const submitted = await all({ state: 'matched' });
    expect(submitted.seen).toHaveLength(30);
    const other = await data.withUserTx(a, (tx) => svc.list(tx, a, { profileId: randomUUID() }));
    expect(other).toMatchObject({ items: [], total: 0, nextCursor: null });
  });

  it('never returns another user’s row, and a foreign id is not found', async () => {
    const mine = await all();
    expect(mine.seen).not.toContain(foreignId);
    const theirs = await data.withUserTx(b, (tx) => svc.list(tx, b, {}));
    expect(theirs.items.map((i) => i.id)).toEqual([foreignId]);
    expect(await data.withUserTx(a, (tx) => svc.detail(tx, a, foreignId))).toBeNull();
    expect(await data.withUserTx(b, (tx) => svc.detail(tx, b, detailId))).toBeNull();
  });

  it('caps the detail emails at 100, newest first', async () => {
    await tdb.pool.query(
      `INSERT INTO email_events (user_id, gmail_message_id, category, linked_application_id, received_at)
       SELECT $1, 'cap' || n, 'other', $2, '2026-11-01T00:00:00Z'::timestamptz + n * interval '1 minute'
         FROM generate_series(1, 120) n`,
      [a, detailId],
    );
    const d = await data.withUserTx(a, (tx) => svc.detail(tx, a, detailId));
    expect(d?.emails).toHaveLength(100);
    await tdb.pool.query(`DELETE FROM email_events WHERE gmail_message_id LIKE 'cap%'`);
  });

  it('rejects a malformed cursor', async () => {
    await expect(
      data.withUserTx(a, (tx) => svc.list(tx, a, { cursor: 'not-a-cursor' })),
    ).rejects.toBeInstanceOf(InvalidCursorError);
    const forged = Buffer.from(
      JSON.stringify({ u: "'; DROP TABLE x;--", i: randomUUID() }),
    ).toString('base64url');
    await expect(
      data.withUserTx(a, (tx) => svc.list(tx, a, { cursor: forged })),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });

  it('the detail has the timeline in order, the linked email as a label only, and no strength without a match', async () => {
    const d = await data.withUserTx(a, (tx) => svc.detail(tx, a, detailId));
    expect(d).toMatchObject({
      id: detailId,
      state: 'queued',
      lane: 'auto',
      profile: 'Backend',
      strength: null,
      strengthParts: [],
    });
    expect(d?.timeline.map((e) => [e.fromState, e.toState, e.actor])).toEqual([
      [null, 'queued', 'system'],
      ['queued', 'interview_requested', 'user'],
    ]);
    expect(d?.emails).toEqual([
      {
        id: expect.any(String) as string,
        category: 'interview_request',
        receivedAt: '2026-12-04T10:00:00.000Z',
      },
    ]);
    expect(JSON.stringify(d)).not.toMatch(/subject|sender|body/i);
  });
});
