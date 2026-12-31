/**
 * T-401 tailoring inputs: only citable facts (verified, not never-use) of the user's own entries,
 * the user's skills and voice, and the posting's latest enrichment. RLS keeps another user's rows
 * out even when the query is asked for them.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { loadTailoringInputs } from './tailoring.js';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-401 loadTailoringInputs', () => {
  let tdb: TestDatabase;
  let db: Database;
  const a = randomUUID();
  const b = randomUUID();
  let jobId = '';
  let current = '';
  let past = '';
  let typed = '';
  let school = '';
  const imported: string[] = [];
  const ids: Record<string, string> = {};

  const one = async (text: string, values: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id ?? '';
  const fact = (
    user: string,
    item: string | null,
    text: string,
    verified: boolean,
    neverUse = false,
  ) =>
    one(
      `INSERT INTO experience_facts (user_id, experience_item_id, text, tools, metric_value, user_verified_at, never_use)
       VALUES ($1, $2, $3, ARRAY['Redis'], 40, ${verified ? 'now()' : 'NULL'}, $4) RETURNING id`,
      [user, item, text, neverUse],
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_${n}`,
        `${n}@example.test`,
      ]);
    }
    past = await one(
      "INSERT INTO experience_items (user_id, title, employer, start_date, end_date) VALUES ($1, 'Engineer', 'Contoso', '2018-06-01', '2021-02-01') RETURNING id",
      [a],
    );
    current = await one(
      "INSERT INTO experience_items (user_id, title, employer, start_date, is_current) VALUES ($1, 'Senior Engineer', 'Northwind', '2021-03-01', true) RETURNING id",
      [a],
    );
    school = await one(
      "INSERT INTO experience_items (user_id, title, kind) VALUES ($1, 'BSc', 'education') RETURNING id",
      [a],
    );
    const other = await one(
      "INSERT INTO experience_items (user_id, title) VALUES ($1, 'Other user role') RETURNING id",
      [b],
    );
    ids['verified'] = await fact(a, current, 'Cut latency 40% with Redis', true);
    ids['unverified'] = await fact(a, current, 'Unverified claim', false);
    ids['neverUse'] = await fact(a, past, 'Hidden by the user', true, true);
    ids['pastVerified'] = await fact(a, past, 'Built the ETL pipeline', true);
    ids['education'] = await fact(a, school, 'Thesis on caching', true);
    // T-844: a project typed by hand is an item; an imported one lists its facts.
    typed = await one(
      "INSERT INTO experience_items (user_id, title, kind) VALUES ($1, 'Bus tracker', 'project') RETURNING id",
      [a],
    );
    ids['course'] = await fact(a, typed, 'Built a bus tracker', true);
    ids['demo'] = await fact(a, null, 'Showed the demo to 30 people', true);
    ids['loose'] = await fact(a, null, 'Tied to nothing', true);
    ids['projectUnverified'] = await fact(a, null, 'Project claim not verified', false);
    const listed = [ids['demo'], ids['projectUnverified'], ids['verified']];
    for (const name of ['Demo day', 'Demo day again'])
      imported.push(
        await one(
          'INSERT INTO projects (user_id, name, fact_ids) VALUES ($1, $2, $3::uuid[]) RETURNING id',
          [a, name, listed],
        ),
      );
    // Another user's project that names a's fact brings nothing to b, and nothing to a.
    await one(
      "INSERT INTO projects (user_id, name, fact_ids) VALUES ($1, 'Not yours', $2::uuid[]) RETURNING id",
      [b, [ids['loose']]],
    );
    ids['otherUser'] = await fact(b, other, 'Belongs to b', true);
    await tdb.pool.query(
      "INSERT INTO skills (user_id, name) VALUES ($1, 'TypeScript'), ($1, 'go'), ($2, 'Rust')",
      [a, b],
    );
    await tdb.pool.query(
      "INSERT INTO voice_profile (user_id, style_features, banned_phrases) VALUES ($1, NULL, ARRAY['rockstar'])",
      [a],
    );
    const company = await one(
      "INSERT INTO companies (name) VALUES ('Example Payments') RETURNING id",
    );
    jobId = await one(
      "INSERT INTO jobs (title, company_id, terms_flags, content_hash) VALUES ('Backend Engineer', $1, $2::jsonb, 'h1') RETURNING id",
      [company, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    for (const [v, kind] of [
      [1, 'Old term'],
      [2, 'Kafka'],
    ] as const) {
      await tdb.pool.query(
        `INSERT INTO job_enrichments (content_hash, enrichment_version, requirements, knockouts, prompt_versions, cost_usd_micros)
         VALUES ('h1', $1, $2::jsonb, '[]'::jsonb, '{}'::jsonb, 0)`,
        [v, JSON.stringify([{ text: kind, kind: 'skill', required: true, years: null }])],
      );
    }
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('returns only citable facts of the user, roles newest first', async () => {
    const r = await withUserTx(db, a, (tx) => loadTailoringInputs(tx, a, jobId));
    expect(r?.roles.slice(0, 2).map((x) => x.id)).toEqual([current, past]);
    expect(r?.roles[0]).toMatchObject({ startDate: '2021-03-01', endDate: null, isCurrent: true });
    expect(r?.facts.map((f) => f.id).sort()).toEqual(
      [ids['verified'], ids['pastVerified'], ids['education'], ids['course'], ids['demo']].sort(),
    );
    expect(r?.facts.find((f) => f.id === ids['verified'])).toMatchObject({
      itemId: current,
      metricValue: 40,
      tools: ['Redis'],
    });
    expect(r?.skills).toEqual(['go', 'TypeScript']);
    expect(r?.voice).toEqual({ styleFeatures: null, bannedPhrases: ['rockstar'] });
  });

  it('T-844: brings projects, education and volunteering under their true kind, after the jobs', async () => {
    const r = await withUserTx(db, a, (tx) => loadTailoringInputs(tx, a, jobId));
    const kinds = new Map(r?.roles.map((x) => [x.id, x.kind]));
    expect(kinds.get(current)).toBe('role');
    expect(kinds.get(school)).toBe('education');
    expect(kinds.get(typed)).toBe('project');
    for (const id of imported) expect(kinds.get(id)).toBe('project');
    expect(kinds.size).toBe(6);
    const fact = (id: string | undefined) => r?.facts.find((f) => f.id === id);
    expect(fact(ids['education'])).toMatchObject({ itemId: school, kind: 'education' });
    expect(fact(ids['course'])).toMatchObject({ itemId: typed, kind: 'project' });
    // Listed by two projects: offered once, under the first.
    expect(fact(ids['demo'])).toMatchObject({ itemId: [...imported].sort()[0], kind: 'project' });
    // A job's fact stays with the job, whatever project also names it.
    expect(fact(ids['verified'])).toMatchObject({ itemId: current, kind: 'role' });
    expect(fact(ids['loose'])).toBeUndefined();
    expect(fact(ids['projectUnverified'])).toBeUndefined();
  });

  it('reads the posting with its latest enrichment', async () => {
    const r = await withUserTx(db, a, (tx) => loadTailoringInputs(tx, a, jobId));
    expect(r?.posting).toEqual({
      title: 'Backend Engineer',
      company: 'Example Payments',
      requirements: [{ text: 'Kafka', kind: 'skill', required: true, years: null }],
    });
  });

  it('cannot read another user rows, even when asked for them', async () => {
    const r = await withUserTx(db, b, (tx) => loadTailoringInputs(tx, a, jobId));
    expect(r?.roles).toEqual([]);
    expect(r?.facts).toEqual([]);
    expect(r?.skills).toEqual([]);
  });

  it('returns null for an unknown job', async () => {
    expect(await withUserTx(db, a, (tx) => loadTailoringInputs(tx, a, randomUUID()))).toBeNull();
  });
});
