/**
 * T-203 repository (docs/design/T-203.md sections 3 and 8): ownership of every reference a client
 * or a merge can write (watchdog item 1: FKs ignore RLS), idempotent import creation, and a merge
 * that inserts, fills and re-anchors only the caller's own rows.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';
import { type Database } from './client.js';
import {
  applyMerge,
  createResumeImport,
  FileNotReadyError,
  InvalidReferenceError,
  loadBank,
  loadImportSource,
  type MergeInput,
} from './experience.js';
import { withSystemTx, withUserTx } from './tx.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const emptyPlan = (): MergeInput => ({
  insertItems: [],
  fillItems: [],
  insertFacts: [],
  refreshFactSpans: [],
  insertSkills: [],
  insertProjects: [],
});

describe.skipIf(DATABASE_URL === undefined)('T-203 experience repository', () => {
  let tdb: TestDatabase;
  let db: Database;
  // System scopes run on the worker login: the app login cannot SET ROLE autopilot_worker.
  let wdb: Database;
  const a = randomUUID();
  const b = randomUUID();
  let fileA = '';
  let fileB = '';
  let otherPurposeA = '';

  const file = async (user: string, purpose: string) =>
    (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO files (user_id, purpose, object_key, sha256, scan_status) VALUES ($1, $2, $3, 'x', 'clean') RETURNING id",
        [user, purpose, `k/${randomUUID()}`],
      )
    ).rows[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    wdb = await loginDatabase(tdb, 'worker');
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_${n}${id.slice(0, 4)}`,
        `${n}@example.test`,
      ]);
    }
    fileA = await file(a, 'resume');
    fileB = await file(b, 'resume');
    otherPurposeA = await file(a, 'writing_sample');
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('a file whose scan is not clean is file_not_ready and writes nothing', async () => {
    for (const status of ['pending', 'quarantined']) {
      const id = await file(a, 'resume');
      await tdb.pool.query('UPDATE files SET scan_status = $1 WHERE id = $2', [status, id]);
      await expect(withUserTx(db, a, (tx) => createResumeImport(tx, a, id))).rejects.toBeInstanceOf(
        FileNotReadyError,
      );
    }
    const count = await tdb.pool.query('SELECT count(*)::int AS n FROM resume_imports');
    expect(count.rows[0]).toEqual({ n: 0 });
  });

  it("user B cannot create an import on user A's file (invalid_reference, nothing written)", async () => {
    await expect(
      withUserTx(db, b, (tx) => createResumeImport(tx, b, fileA)),
    ).rejects.toBeInstanceOf(InvalidReferenceError);
    // Even claiming to be A inside B's transaction: RLS hides A's file, so still refused.
    await expect(withUserTx(db, b, (tx) => createResumeImport(tx, a, fileA))).rejects.toThrow();
    const count = await tdb.pool.query('SELECT count(*)::int AS n FROM resume_imports');
    expect(count.rows[0]).toEqual({ n: 0 });
  });

  it('refuses a file that is not a resume, and an unknown id', async () => {
    await expect(
      withUserTx(db, a, (tx) => createResumeImport(tx, a, otherPurposeA)),
    ).rejects.toBeInstanceOf(InvalidReferenceError);
    await expect(
      withUserTx(db, a, (tx) => createResumeImport(tx, a, randomUUID())),
    ).rejects.toBeInstanceOf(InvalidReferenceError);
  });

  it('creating twice for the same file returns the same import', async () => {
    const first = await withUserTx(db, a, (tx) => createResumeImport(tx, a, fileA));
    const second = await withUserTx(db, a, (tx) => createResumeImport(tx, a, fileA));
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.row.id).toBe(first.row.id);
    expect(first.row.status).toBe('queued');
    const src = await withSystemTx(
      wdb,
      { scope: 'workflow_step', userId: a, reason: 'test', trace: testTraceOrigin() },
      (tx) => loadImportSource(tx, first.row.id),
    );
    expect(src?.file).toMatchObject({
      id: fileA,
      purpose: 'resume',
      scanStatus: 'clean',
      ownerId: a,
    });
  });

  it('a merge writes only the owner rows, with server-side source_import_id', async () => {
    const imp = (await withUserTx(db, a, (tx) => createResumeImport(tx, a, fileA))).row.id;
    const plan: MergeInput = {
      ...emptyPlan(),
      insertItems: [
        {
          kind: 'role',
          employer: 'Initech',
          title: 'Engineer',
          location: null,
          employmentType: null,
          start: { date: '2020-03-01', precision: 'month' },
          end: null,
          isCurrent: true,
          header: [0, 20],
          matchKey: 'initech|engineer',
        },
      ],
      insertFacts: [
        {
          item: { inserted: 0 },
          text: 'Cut latency by 40%',
          metric: { value: 40, unit: '%' },
          tools: [],
          span: [21, 45],
          textHash: 'h1',
        },
      ],
      insertSkills: [{ name: 'Go' }, { name: 'go' }],
      insertProjects: [
        {
          name: 'Ledgerly',
          description: null,
          url: 'https://ledgerly.test',
          facts: [
            {
              text: 'Reached 1,200 stars',
              metric: null,
              tools: [],
              span: [60, 80],
              textHash: 'h2',
            },
          ],
        },
      ],
    };
    const out = await withSystemTx(
      wdb,
      { scope: 'workflow_step', userId: a, reason: 'test', trace: testTraceOrigin() },
      (tx) => applyMerge(tx, a, imp, plan),
    );
    expect(out.itemIds).toHaveLength(1);
    expect(out.factIds).toHaveLength(2);
    const bank = await withUserTx(db, a, (tx) => loadBank(tx, a));
    expect(bank.items.map((i) => i.title)).toEqual(['Engineer']);
    expect(bank.skillNames).toEqual(['Go']);
    expect(bank.projectNames).toEqual(['Ledgerly']);
    const facts = await tdb.pool.query<{ source_import_id: string; origin: string }>(
      'SELECT source_import_id, origin FROM experience_facts WHERE user_id = $1',
      [a],
    );
    expect(facts.rows.every((r) => r.source_import_id === imp && r.origin === 'resume')).toBe(true);
    expect((await withUserTx(db, b, (tx) => loadBank(tx, a))).items).toEqual([]);
  });

  it("a merge that names another user's item, fact or import is refused whole", async () => {
    const impB = (await withUserTx(db, b, (tx) => createResumeImport(tx, b, fileB))).row.id;
    const impA = (await withUserTx(db, a, (tx) => createResumeImport(tx, a, fileA))).row.id;
    const itemA = (await withUserTx(db, a, (tx) => loadBank(tx, a))).items[0]?.id ?? '';
    const factA = (await withUserTx(db, a, (tx) => loadBank(tx, a))).facts[0]?.id ?? '';
    const sys = {
      scope: 'workflow_step' as const,
      userId: b,
      reason: 'test',
      trace: testTraceOrigin(),
    };
    const fact = { text: 'x', metric: null, tools: [], span: [0, 1] as const, textHash: 'h' };
    for (const plan of [
      { ...emptyPlan(), insertFacts: [{ ...fact, item: { existing: itemA } }] },
      { ...emptyPlan(), fillItems: [{ id: itemA, set: { location: 'Remote' } }] },
      { ...emptyPlan(), refreshFactSpans: [{ id: factA, span: [0, 5] as const }] },
    ]) {
      await expect(
        withSystemTx(wdb, sys, (tx) => applyMerge(tx, b, impB, plan)),
      ).rejects.toBeInstanceOf(InvalidReferenceError);
    }
    await expect(
      withSystemTx(wdb, sys, (tx) => applyMerge(tx, b, impA, emptyPlan())),
    ).rejects.toBeInstanceOf(InvalidReferenceError);
    const n = await tdb.pool.query(
      'SELECT count(*)::int AS n FROM experience_facts WHERE user_id = $1',
      [b],
    );
    expect(n.rows[0]).toEqual({ n: 0 });
  });
});
