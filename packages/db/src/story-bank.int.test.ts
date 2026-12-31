/** T-601 story bank and prep packs against real Postgres: cited facts, RLS, edits survive rebuilds. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { savePrepPack, type PrepPackWrite } from './prep-packs.js';
import {
  hideStoriesWithUncitableFacts,
  listStories,
  storyKeyOf,
  upsertStories,
  type StoryWrite,
} from './story-bank.js';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  seedApplication,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-601 story bank', () => {
  let tdb: TestDatabase;
  let db: Database;
  const a = randomUUID();
  const b = randomUUID();
  let itemId = '';
  let fact1 = '';
  let fact2 = '';
  let unverified = '';
  let appA = '';
  let appA2 = '';
  let appB = '';
  let itemA = '';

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
    unverified =
      (
        await tdb.pool.query<{ id: string }>(
          "INSERT INTO experience_facts (user_id, experience_item_id, text) VALUES ($1, $2, 'Not yet verified') RETURNING id",
          [a, itemId],
        )
      ).rows[0]?.id ?? '';
    appA = await seedApplication(tdb.pool, { userId: a, state: 'queued' });
    appA2 = await seedApplication(tdb.pool, { userId: a, state: 'queued' });
    appB = await seedApplication(tdb.pool, { userId: b, state: 'queued' });
    const event = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO email_events (user_id, gmail_message_id, category) VALUES ($1, 'm1', 'interview_scheduling') RETURNING id",
        [a],
      )
    ).rows[0]?.id;
    itemA =
      (
        await tdb.pool.query<{ id: string }>(
          "INSERT INTO interview_items (user_id, email_event_id, application_id, sender_verified, status) VALUES ($1, $2, $3, false, 'to_schedule') RETURNING id",
          [a, event, appA],
        )
      ).rows[0]?.id ?? '';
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

  it('T-844: keeps a story about an imported project, and only with that project’s own facts', async () => {
    const one = async (text: string, args: unknown[]) =>
      (await tdb.pool.query<{ id: string }>(text, args)).rows[0]?.id ?? '';
    const loose = await one(
      "INSERT INTO experience_facts (user_id, text, user_verified_at) VALUES ($1, 'Built a bus tracker', now()) RETURNING id",
      [a],
    );
    const make = (user: string, facts: string[]) =>
      one(
        "INSERT INTO projects (user_id, name, fact_ids) VALUES ($1, 'Bus', $2::uuid[]) RETURNING id",
        [user, facts],
      );
    const mine = await make(a, [loose, fact1]);
    const theirs = await make(b, [loose]);
    const write = (item: string, facts: string[]) =>
      withUserTx(db, a, (tx) => upsertStories(tx, a, [story({ itemId: item, factIds: facts })]));
    const [id] = await write(mine, [loose]);
    const kept = (await withUserTx(db, a, (tx) => listStories(tx, a))).find((s) => s.id === id);
    expect(kept).toMatchObject({ itemId: null, factIds: [loose] });
    // The same story again is the same row.
    expect(await write(mine, [loose])).toEqual([id]);
    await expect(write(theirs, [loose])).rejects.toThrow(/refused/);
    // A job's fact belongs to the job, even when the project lists it.
    await expect(write(mine, [fact1])).rejects.toThrow(/refused/);
    await expect(write(itemId, [loose])).rejects.toThrow(/refused/);
    await tdb.pool.query('DELETE FROM story_bank WHERE id = $1', [id]);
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

  it("refuses a story naming another user's item or facts (FK checks ignore RLS)", async () => {
    const before = await tdb.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM story_bank');
    await expect(
      withUserTx(db, b, (tx) => upsertStories(tx, b, [story({ title: 'Stolen' })])),
    ).rejects.toThrow(/story refused/);
    await expect(
      withUserTx(db, a, (tx) => upsertStories(tx, a, [story({ factIds: [unverified] })])),
    ).rejects.toThrow(/story refused/);
    const after = await tdb.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM story_bank');
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  });

  it('lists stories saved together in a fixed order: by title, not by id', async () => {
    // One transaction gives both rows the same created_at; ids alone would decide the order.
    const newFact = async (text: string) =>
      (
        await tdb.pool.query<{ id: string }>(
          'INSERT INTO experience_facts (user_id, experience_item_id, text, user_verified_at) VALUES ($1, $2, $3, now()) RETURNING id',
          [a, itemId, text],
        )
      ).rows[0]?.id ?? '';
    const [fz, fa] = [await newFact('Rolled out zeta'), await newFact('Launched alpha')];
    await withUserTx(db, a, (tx) =>
      upsertStories(tx, a, [
        story({ title: 'Zeta rollout', action: 'Rolled out zeta.', factIds: [fz] }),
        story({ title: 'Alpha launch', action: 'Launched alpha.', factIds: [fa] }),
      ]),
    );
    const titles = (await withUserTx(db, a, (tx) => listStories(tx, a)))
      .map((r) => r.title)
      .filter((t) => t === 'Zeta rollout' || t === 'Alpha launch');
    expect(titles).toEqual(['Alpha launch', 'Zeta rollout']);
  });

  const pack = (over: Partial<PrepPackWrite> = {}): PrepPackWrite => ({
    applicationId: appA,
    interviewItemId: itemA,
    stage: 'unknown',
    status: 'ready',
    questions: { questions: [] },
    sources: [],
    factIds: [fact1],
    briefStatus: null,
    brief: null,
    promptVersions: {},
    packVersion: 1,
    ...over,
  });

  it('saves one pack per application', async () => {
    const first = await withUserTx(db, a, (tx) => savePrepPack(tx, a, pack()));
    const again = await withUserTx(db, a, (tx) =>
      savePrepPack(tx, a, pack({ status: 'partial', interviewItemId: null })),
    );
    expect(again).toBe(first);
    const r = await tdb.pool.query<{ status: string; interview_item_id: string }>(
      'SELECT status, interview_item_id FROM prep_packs WHERE id = $1',
      [first],
    );
    expect(r.rows).toEqual([{ status: 'partial', interview_item_id: itemA }]);
  });

  it("refuses a pack naming another user's application, item or facts", async () => {
    const refused = /prep pack refused/;
    await expect(
      withUserTx(db, b, (tx) => savePrepPack(tx, b, pack({ interviewItemId: null, factIds: [] }))),
    ).rejects.toThrow(refused);
    await expect(
      withUserTx(db, b, (tx) => savePrepPack(tx, b, pack({ applicationId: appB, factIds: [] }))),
    ).rejects.toThrow(refused);
    await expect(
      withUserTx(db, b, (tx) =>
        savePrepPack(tx, b, pack({ applicationId: appB, interviewItemId: null })),
      ),
    ).rejects.toThrow(refused);
    // The user's own item, but on another application.
    await expect(
      withUserTx(db, a, (tx) => savePrepPack(tx, a, pack({ applicationId: appA2 }))),
    ).rejects.toThrow(refused);
    const r = await tdb.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM prep_packs WHERE user_id = $1',
      [b],
    );
    expect(r.rows[0]?.n).toBe(0);
  });
});
