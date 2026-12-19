/** T-601 story bank and prep packs against real Postgres: cited facts, RLS, edits survive rebuilds. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from './client.js';
import {
  hideStoriesWithUncitableFacts,
  listStories,
  storyKeyOf,
  upsertStories,
  type StoryWrite,
} from './prep-packs.js';
import { withUserTx } from './tx.js';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-601 story bank', () => {
  let tdb: TestDatabase;
  let db: Database;
  const a = randomUUID();
  const b = randomUUID();
  let itemId = '';
  let fact1 = '';
  let fact2 = '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = createDatabase(tdb.pool);
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    const it0 = await tdb.pool.query<{ id: string }>(
      "INSERT INTO experience_items (user_id, title) VALUES ($1, 'Engineer') RETURNING id",
      [a],
    );
    itemId = it0.rows[0]?.id ?? '';
    const f = async (text: string) =>
      (
        await tdb.pool.query<{ id: string }>(
          'INSERT INTO experience_facts (user_id, experience_item_id, text, user_verified_at) VALUES ($1, $2, $3, now()) RETURNING id',
          [a, itemId, text],
        )
      ).rows[0]?.id ?? '';
    fact1 = await f('Cut p99 latency by 40%');
    fact2 = await f('Led the migration to Postgres 16');
  });
  afterAll(async () => {
    await tdb.drop();
  });

  const story = (over: Partial<StoryWrite> = {}): StoryWrite => ({
    itemId,
    title: 'Latency work',
    competencies: ['technical_depth'],
    situation: 'Pages were slow.',
    task: null,
    action: 'Profiled and cached the hot path.',
    result: 'p99 fell 40%.',
    factIds: [fact1],
    ...over,
  });

  it('the content key ignores fact order', () => {
    expect(storyKeyOf('i', ['b', 'a'])).toBe(storyKeyOf('i', ['a', 'b']));
    expect(storyKeyOf('i', ['a'])).not.toBe(storyKeyOf('j', ['a']));
  });

  it('refuses a story that cites no fact, in code and in the database', async () => {
    await expect(
      withUserTx(db, a, (tx) => upsertStories(tx, a, [story({ factIds: [] })])),
    ).rejects.toThrow(/at least one fact/);
    await expect(
      tdb.pool.query(
        "INSERT INTO story_bank (user_id, title, action, fact_ids) VALUES ($1, 't', 'a', '{}')",
        [a],
      ),
    ).rejects.toThrow(/story_bank_cites_facts_ck/);
  });

  it('a rebuild refreshes an unedited story and keeps an edited one', async () => {
    const [id] = await withUserTx(db, a, (tx) => upsertStories(tx, a, [story()]));
    const [again] = await withUserTx(db, a, (tx) =>
      upsertStories(tx, a, [story({ action: 'Rewrote the cache.' })]),
    );
    expect(again).toBe(id);
    let rows = await withUserTx(db, a, (tx) => listStories(tx, a));
    expect(rows.find((r) => r.id === id)?.action).toBe('Rewrote the cache.');

    await tdb.pool.query(
      "UPDATE story_bank SET action = 'My words.', edited_at = now() WHERE id = $1",
      [id],
    );
    await withUserTx(db, a, (tx) => upsertStories(tx, a, [story({ action: 'Model words.' })]));
    rows = await withUserTx(db, a, (tx) => listStories(tx, a));
    expect(rows.find((r) => r.id === id)?.action).toBe('My words.');
  });

  it('another user cannot see the stories', async () => {
    const rows = await withUserTx(db, b, (tx) => listStories(tx, a));
    expect(rows).toEqual([]);
  });

  it('hides a story whose fact stops being citable', async () => {
    const [id] = await withUserTx(db, a, (tx) =>
      upsertStories(tx, a, [story({ title: 'Migration', factIds: [fact2] })]),
    );
    await tdb.pool.query('UPDATE experience_facts SET never_use = true WHERE id = $1', [fact2]);
    const n = await withUserTx(db, a, (tx) => hideStoriesWithUncitableFacts(tx, a));
    expect(n).toBe(1);
    const rows = await withUserTx(db, a, (tx) => listStories(tx, a));
    expect(rows.map((r) => r.id)).not.toContain(id);
  });
});
