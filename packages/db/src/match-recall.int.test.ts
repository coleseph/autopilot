/**
 * T-831: the filters of the vector search, against a real database. The benchmark at 500,000 jobs
 * is match-recall.bench.int.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { recallAdmits, type RecallFilterSpec, type RecallJob } from '@autopilot/core';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DataAccess } from './index.js';
import { markRecalledForUpgrade, onePerRole, recallJobs } from './match-recall.js';
import {
  TEST_TERMS_FLAGS,
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

const DIMS = 1024;
/** Nobody's own boards matter here: every job is on a confirmed board or on none. */
const USER = '00000000-0000-7000-8000-000000000831';
/** A unit vector at `angle` from the query: the larger the angle, the further away. */
const at = (angle: number): string =>
  `[${[Math.cos(angle), Math.sin(angle), ...Array.from({ length: DIMS - 2 }, () => 0)].join(',')}]`;
const QUERY = [1, 0, ...Array.from({ length: DIMS - 2 }, () => 0)];

interface Place {
  kind: 'onsite' | 'hybrid' | 'remote';
  city: string | null;
  region: string | null;
  country: string | null;
  lat: number | null;
  lon: number | null;
}
interface Seed {
  key: string;
  angle: number;
  level?: 'none' | 'basic' | 'full';
  seniority?: string | null;
  remoteType?: string | null;
  /** The stored employment type and where it came from (`ats` states it, `title` guesses it). */
  employment?: { type: string; source: 'ats' | 'title' } | null;
  companyId?: string | null;
  places?: Place[];
  closed?: boolean;
  /** Key of the job this one is a second posting of. */
  copyOf?: string;
  /** Key of the job whose role this one shares without being marked a copy. */
  sameRoleAs?: string;
}

const EMPLOYMENTS: ({ type: string; source: 'ats' | 'title' } | null)[] = [
  null,
  { type: 'contract', source: 'ats' },
  { type: 'full_time', source: 'ats' },
  { type: 'internship', source: 'title' },
];

describe.skipIf(DATABASE_URL === undefined)('T-831 vector recall with the filters inside', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const ids = new Map<string, string>();
  const id = (key: string): string => ids.get(key) ?? '';
  const keyOf = (jobId: string): string => [...ids].find(([, v]) => v === jobId)?.[0] ?? jobId;

  async function seed(jobs: readonly Seed[]): Promise<void> {
    for (const j of jobs) {
      const jobId = randomUUID();
      ids.set(j.key, jobId);
      await tdb.pool.query(
        `INSERT INTO jobs (id, title, terms_flags, external_id, content_hash, enrich_level,
           enrich_status, enriched_hash, seniority, remote_type, company_id, closed_at, duplicate_of,
           employment_type, employment_type_source)
         VALUES ($1, $2, $3::jsonb, $2, 'h', $4, 'done', 'h', $5, $6, $7, $8, $9, $10, $11)`,
        [
          jobId,
          j.key,
          JSON.stringify(TEST_TERMS_FLAGS),
          j.level ?? 'basic',
          j.seniority ?? null,
          j.remoteType ?? null,
          j.companyId ?? null,
          j.closed === true ? new Date() : null,
          j.copyOf === undefined ? null : id(j.copyOf),
          j.employment?.type ?? null,
          j.employment?.source ?? null,
        ],
      );
      const shared = j.copyOf ?? j.sameRoleAs;
      if (shared === undefined) {
        await tdb.pool.query(
          `WITH r AS (INSERT INTO job_roles (primary_job_id) VALUES ($1) RETURNING id)
           UPDATE jobs SET role_id = (SELECT id FROM r) WHERE id = $1`,
          [jobId],
        );
      } else {
        await tdb.pool.query(
          `UPDATE jobs SET role_id = (SELECT role_id FROM jobs WHERE id = $2) WHERE id = $1`,
          [jobId, id(shared)],
        );
      }
      await tdb.pool.query(
        `INSERT INTO job_embeddings (job_id, model, vector, content_hash) VALUES ($1, 'm', $2::vector, 'h')`,
        [jobId, at(j.angle)],
      );
      for (const p of j.places ?? []) {
        await tdb.pool.query(
          `INSERT INTO job_locations (job_id, kind, city, region, country, lat, lon)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [jobId, p.kind, p.city, p.region, p.country, p.lat, p.lon],
        );
      }
    }
  }
  const recall = (limit: number, filter?: RecallFilterSpec): Promise<string[]> =>
    data.withSystemTx(
      { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
      async (tx) =>
        (await recallJobs(tx, QUERY, { model: 'm', limit, filter, userId: USER })).map((h) =>
          keyOf(h.jobId),
        ),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 2 });
  }, 120_000);
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-831 AC 2: no two results are the same role; a role is found through its primary posting', async () => {
    await seed([
      { key: 'role-a', angle: 0.02 },
      { key: 'role-a-copy', angle: 0.01, copyOf: 'role-a' },
      { key: 'role-b', angle: 0.04 },
      // A second posting of role b that the duplicate finder has not marked: nearer than its primary.
      { key: 'role-b-twin', angle: 0.03, sameRoleAs: 'role-b' },
      { key: 'role-c', angle: 0.05 },
    ]);
    expect(await recall(10)).toEqual(['role-a', 'role-b', 'role-c']);
    // Title recall can bring a role's other posting: the union keeps one, the primary.
    const kept = await data.withSystemTx(
      { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
      (tx) => onePerRole(tx, [id('role-b-twin'), id('role-c'), id('role-b'), id('role-a-copy')]),
    );
    expect(kept.map(keyOf)).toEqual(['role-c', 'role-b', 'role-a-copy']);
  });

  it('a job with only rule-based fields takes part and is marked for the model; one the rules have not read does not', async () => {
    await seed([
      { key: 'rules-only', angle: 0.06, level: 'basic' },
      { key: 'enriched', angle: 0.07, level: 'full' },
      { key: 'unread', angle: 0.065, level: 'none' },
      { key: 'closed', angle: 0.066, closed: true },
    ]);
    const got = await recall(20);
    expect(got).toEqual(expect.arrayContaining(['rules-only', 'enriched']));
    expect(got).not.toContain('unread');
    expect(got).not.toContain('closed');
    const marked = await data.withSystemTx(
      { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
      (tx) => markRecalledForUpgrade(tx, [id('enriched'), id('rules-only'), id('role-c')], 1),
    );
    // First given, first taken; the enriched one needs nothing.
    expect(marked.map(keyOf)).toEqual(['rules-only']);
    const status = await tdb.pool.query<{ enrich_status: string }>(
      'SELECT enrich_status FROM jobs WHERE id = ANY($1) ORDER BY title',
      [[id('enriched'), id('rules-only'), id('role-c')]],
    );
    expect(status.rows.map((r) => r.enrich_status)).toEqual(['done', 'done', 'pending']);
    // Marked or not, it stays in the results.
    expect(await recall(20)).toContain('rules-only');
  });

  it('a rule-only job on a board nobody confirmed is not marked: it never gets the model fields', async () => {
    await seed([{ key: 'on-own-board', angle: 0.061, level: 'basic' }]);
    const company = await tdb.pool.query<{ id: string }>(
      "INSERT INTO companies (name) VALUES ('T-831 own board') RETURNING id",
    );
    const board = await tdb.pool.query<{ id: string }>(
      "INSERT INTO company_boards (company_id, ats, slug) VALUES ($1, 'fixture', 't831-own') RETURNING id",
      [company.rows[0]?.id],
    );
    await tdb.pool.query('UPDATE jobs SET board_id = $2 WHERE id = $1', [
      id('on-own-board'),
      board.rows[0]?.id,
    ]);
    const mark = () =>
      data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, (tx) =>
        markRecalledForUpgrade(tx, [id('on-own-board')]),
      );
    expect(await mark()).toEqual([]);
    await tdb.pool.query("UPDATE company_boards SET confirmed_via = 'import' WHERE id = $1", [
      board.rows[0]?.id,
    ]);
    expect((await mark()).map(keyOf)).toEqual(['on-own-board']);
  });

  it('the query admits exactly the jobs the reference rule admits, for every filter', async () => {
    const WA = { region: 'US-WA', country: 'US' };
    const places: Record<string, Place[]> = {
      none: [],
      seattle: [{ kind: 'onsite', city: 'Seattle', ...WA, lat: 47.6062, lon: -122.3321 }],
      bellevueBare: [
        {
          kind: 'hybrid',
          city: 'Bellevue',
          region: 'WA',
          country: null,
          lat: 47.6101,
          lon: -122.2015,
        },
      ],
      tacomaNoGeo: [{ kind: 'onsite', city: 'Tacoma', ...WA, lat: null, lon: null }],
      seattleNoGeo: [{ kind: 'onsite', city: 'Seattle', ...WA, lat: null, lon: null }],
      austin: [
        {
          kind: 'onsite',
          city: 'Austin',
          region: 'US-TX',
          country: 'US',
          lat: 30.2672,
          lon: -97.7431,
        },
      ],
      berlin: [
        { kind: 'onsite', city: 'Berlin', region: 'BE', country: 'DE', lat: 52.52, lon: 13.405 },
      ],
      remoteRow: [
        { kind: 'remote', city: null, region: null, country: 'US', lat: null, lon: null },
      ],
      austinAndSeattle: [
        {
          kind: 'onsite',
          city: 'Austin',
          region: 'US-TX',
          country: 'US',
          lat: 30.2672,
          lon: -97.7431,
        },
        { kind: 'onsite', city: 'Seattle', ...WA, lat: 47.6062, lon: -122.3321 },
      ],
    };
    const company = randomUUID();
    await tdb.pool.query(`INSERT INTO companies (id, name) VALUES ($1, 'Excluded Co')`, [company]);
    const jobs: (Seed & { facts: RecallJob })[] = [];
    let n = 0;
    for (const [where, locations] of Object.entries(places))
      for (const remoteType of ['remote', 'hybrid', 'onsite', null])
        for (const seniority of [null, 'junior', 'senior', 'vp'])
          for (const employment of EMPLOYMENTS) {
            const companyId = n % 5 === 0 ? company : null;
            jobs.push({
              key: `grid-${where}-${String(remoteType)}-${String(seniority)}-${employment?.type ?? 'none'}${employment?.source ?? ''}`,
              angle: 0.2 + n * 0.001,
              seniority,
              remoteType,
              employment,
              companyId,
              places: locations,
              // A type only guessed from the title is not passed to the reference: it never filters.
              facts: {
                seniority,
                remoteType,
                employmentType: employment?.source === 'ats' ? employment.type : null,
                companyId,
                locations,
              },
            });
            n += 1;
          }
    await seed(jobs);
    const box = { minLat: 47.1, maxLat: 48.1, minLon: -123.1, maxLon: -121.6 };
    const filters: Record<string, RecallFilterSpec> = {
      nothing: {},
      levels: { levels: ['mid', 'senior', 'staff'] },
      modes: { workModes: ['remote', 'hybrid'] },
      contractOnly: { employmentTypes: ['contract', 'temporary'] },
      permanentOrIntern: { employmentTypes: ['full_time', 'part_time', 'internship'] },
      excluded: { excludedCompanyIds: [company] },
      country: { countries: ['US'] },
      state: { countries: ['US'], areas: [{ region: 'WA' }] },
      cityByName: { areas: [{ region: 'WA', city: 'Seattle' }] },
      cityByRadius: { areas: [{ region: 'WA', city: 'Seattle', box }] },
      twoAreas: {
        areas: [
          { region: 'TX', city: 'Austin' },
          { region: 'WA', city: 'Tacoma' },
        ],
      },
      everything: {
        levels: ['junior'],
        workModes: ['onsite'],
        employmentTypes: ['contract'],
        countries: ['US'],
        areas: [{ region: 'WA', city: 'Seattle', box }],
        excludedCompanyIds: [company],
      },
    };
    for (const [name, filter] of Object.entries(filters)) {
      const got = (await recall(1_000, filter)).filter((k) => k.startsWith('grid-')).sort();
      const want = jobs
        .filter((j) => recallAdmits(filter, j.facts))
        .map((j) => j.key)
        .sort();
      expect(got, name).toEqual(want);
      expect(want.length, name).toBeGreaterThan(0);
    }
    expect(jobs).toHaveLength(576);
  });

  it('T-831 AC 3: a profile limited to one small city gets every matching job there, however far they are from the query', async () => {
    const town = (i: number): Seed => ({
      key: `town-${String(i)}`,
      // The far side of the space: hundreds of remote jobs are nearer to the query.
      angle: 2.5 + i * 0.001,
      remoteType: 'onsite',
      places: [
        { kind: 'onsite', city: 'Bozeman', region: 'US-MT', country: 'US', lat: null, lon: null },
      ],
    });
    await seed([
      ...Array.from({ length: 12 }, (_, i) => town(i)),
      { ...town(99), key: 'town-closed', closed: true },
      { ...town(98), key: 'town-other-mode', remoteType: 'hybrid' },
    ]);
    const filter: RecallFilterSpec = {
      workModes: ['onsite', 'remote'],
      countries: ['US'],
      areas: [{ region: 'MT', city: 'Bozeman' }],
    };
    // Five places in the list, all taken by nearer jobs: the town's jobs come as well.
    const got = await recall(5, filter);
    const local = got.filter((k) => k.startsWith('town-')).sort();
    // The nearest five of the town, ranked exactly.
    expect(local).toEqual(['town-0', 'town-1', 'town-2', 'town-3', 'town-4']);
    expect(got.filter((k) => !k.startsWith('town-'))).toHaveLength(5);
    // With room for them, every one of the twelve.
    const all = (await recall(200, filter)).filter((k) => k.startsWith('town-'));
    expect(all.sort()).toEqual(Array.from({ length: 12 }, (_, i) => `town-${String(i)}`).sort());
  });

  it('migration 0137 runs its pgvector check as a role that does not own the extension', async () => {
    // On RDS the master owns the extension and the migrator does not, so the migration must not
    // run ALTER EXTENSION when there is nothing to update ("must be owner of extension").
    const sql = readFileSync(
      new URL('../migrations/0141_t831_match_recall.sql', import.meta.url),
      'utf8',
    );
    const check = sql.split('--> statement-breakpoint')[0] ?? '';
    expect(check).toContain('ALTER EXTENSION vector UPDATE');
    const role = `t831_not_owner_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const client = await tdb.pool.connect();
    try {
      await client.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER`);
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${role}`);
      await expect(client.query('ALTER EXTENSION vector UPDATE')).rejects.toThrow(/owner/u);
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${role}`);
      await client.query(check);
      await client.query('ROLLBACK');
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      await client.query(`DROP ROLE IF EXISTS ${role}`);
      client.release();
    }
  });
});
