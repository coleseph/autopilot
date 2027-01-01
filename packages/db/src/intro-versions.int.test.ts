/** T-846 saved introduction answers against real Postgres: RLS, fact ownership, history, cap. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  INTRO_OPEN_REQUESTS_MAX,
  INTRO_VERSIONS_PER_PROFILE,
  completeIntroRequest,
  createIntroRequest,
  listIntroRequests,
  loadQueuedIntroRequest,
  IntroSaveError,
  deleteIntroVersion,
  listIntroVersions,
  saveIntroDraft,
  saveIntroEdit,
} from './intro-versions.js';
import { withUserTx, type Tx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-846 intro versions', () => {
  let tdb: TestDatabase;
  let db: Database;
  const a = randomUUID();
  const b = randomUUID();
  let factA = '';
  let factB = '';

  const as = <T>(user: string, fn: (tx: Tx) => Promise<T>) => withUserTx(db, user, fn);
  const draft = (over: object = {}) => ({
    kind: 'intro_30' as const,
    profileKey: 'product roles',
    pieces: [{ text: 'I built the payments retry queue.', factIds: [factA] }],
    promptVersion: 'introAnswer@abc',
    ...over,
  });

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
    const fact = async (u: string) =>
      (
        await tdb.pool.query<{ id: string }>(
          "INSERT INTO experience_facts (user_id, text, user_verified_at) VALUES ($1, 'Built a queue', now()) RETURNING id",
          [u],
        )
      ).rows[0]?.id ?? '';
    factA = await fact(a);
    factB = await fact(b);
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('saves a cited draft and lists it for its owner only', async () => {
    const saved = await as(a, (tx) => saveIntroDraft(tx, a, draft()));
    expect(saved.factIds).toEqual([factA]);
    expect(saved.edited).toBe(false);
    expect(saved.seconds).toBeGreaterThanOrEqual(1);
    expect(await as(a, (tx) => listIntroVersions(tx, a))).toHaveLength(1);
    expect(await as(b, (tx) => listIntroVersions(tx, b))).toHaveLength(0);
    expect(await as(b, (tx) => listIntroVersions(tx, a))).toHaveLength(0);
  });

  it('refuses a draft that cites another person’s fact', async () => {
    await expect(
      as(a, (tx) =>
        saveIntroDraft(tx, a, draft({ pieces: [{ text: 'I built a thing.', factIds: [factB] }] })),
      ),
    ).rejects.toMatchObject({ reason: 'facts_not_yours' });
  });

  it('keeps the old version when the person edits, and the edit cites nothing', async () => {
    const first = await as(a, (tx) => saveIntroDraft(tx, a, draft({ profileKey: 'edit me' })));
    const edited = await as(a, (tx) => saveIntroEdit(tx, a, first.id, 'My own wording.'));
    expect(edited?.edited).toBe(true);
    expect(edited?.factIds).toEqual([]);
    expect(edited?.pieces).toEqual([{ text: 'My own wording.', factIds: [], own: true }]);
    const all = await as(a, (tx) => listIntroVersions(tx, a, { profileKey: 'edit me' }));
    expect(all.map((v) => v.edited).sort()).toEqual([false, true]);
    expect(await as(b, (tx) => saveIntroEdit(tx, b, first.id, 'x'))).toBeNull();
  });

  it('refuses empty, over-long and over-full', async () => {
    for (const bad of [
      draft({ profileKey: '   ' }),
      draft({ profileKey: 'x'.repeat(41) }),
      draft({ pieces: [{ text: '  ', factIds: [factA] }] }),
    ])
      await expect(as(a, (tx) => saveIntroDraft(tx, a, bad))).rejects.toBeInstanceOf(
        IntroSaveError,
      );
    for (let i = 0; i < INTRO_VERSIONS_PER_PROFILE; i++)
      await as(a, (tx) => saveIntroDraft(tx, a, draft({ profileKey: 'full' })));
    await expect(
      as(a, (tx) => saveIntroDraft(tx, a, draft({ profileKey: 'full' }))),
    ).rejects.toMatchObject({ reason: 'full' });
  });

  it('deletes only the owner’s version', async () => {
    const v = await as(a, (tx) => saveIntroDraft(tx, a, draft({ profileKey: 'del' })));
    expect(await as(b, (tx) => deleteIntroVersion(tx, b, v.id))).toBe(false);
    expect(await as(a, (tx) => deleteIntroVersion(tx, a, v.id))).toBe(true);
  });

  it('holds the words only while queued, clears them on completion, and caps open requests', async () => {
    const mk = (n: string) =>
      as(a, (tx) =>
        createIntroRequest(tx, a, {
          kind: 'gap',
          profileKey: n,
          jobId: null,
          ownWords: ['I took a year out.'],
        }),
      );
    const first = await mk('r1');
    expect(first?.status).toBe('queued');
    const loaded = await as(a, (tx) => loadQueuedIntroRequest(tx, a, first?.id ?? ''));
    expect(loaded?.ownWords).toEqual(['I took a year out.']);
    expect(await as(b, (tx) => loadQueuedIntroRequest(tx, b, first?.id ?? ''))).toBeNull();
    await as(a, (tx) =>
      completeIntroRequest(tx, a, first?.id ?? '', {
        status: 'refused',
        refusal: 'needs_own_words',
        versionId: null,
      }),
    );
    expect(await as(a, (tx) => loadQueuedIntroRequest(tx, a, first?.id ?? ''))).toBeNull();
    const words = await tdb.pool.query<{ own_words: string[] }>(
      'SELECT own_words FROM intro_requests WHERE id = $1',
      [first?.id],
    );
    expect(words.rows[0]?.own_words).toEqual([]);
    for (let i = 0; i < INTRO_OPEN_REQUESTS_MAX; i++)
      expect(await mk(`q${String(i)}`)).not.toBeNull();
    expect(await mk('over')).toBeNull();
    expect((await as(b, (tx) => listIntroRequests(tx, b))).length).toBe(0);
  });
});
