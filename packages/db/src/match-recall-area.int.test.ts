/**
 * T-886: the exact search over the jobs of a person's areas (a city, a radius, states), on the
 * half-precision vector inside the row. The filters themselves are tested in
 * match-recall.int.test.ts; the benchmark at 500,000 jobs is match-recall.bench.int.test.ts.
 */
import { randomUUID } from 'node:crypto';
import type { RecallFilterSpec } from '@autopilot/core';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DataAccess } from './index.js';
import { areaExact, eligible, recallJobs } from './match-recall.js';
import {
  TEST_TERMS_FLAGS,
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

const DIMS = 1024;
/** Nobody's own boards matter here: every job is on a confirmed board or on none. */
const USER = '00000000-0000-7000-8000-000000000886';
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
  remoteType: string;
  places?: Place[];
  closed?: boolean;
}

const gotham = (lat: number | null, lon: number | null): Place => ({
  kind: 'onsite',
  city: 'Gotham',
  region: 'US-NY',
  country: 'US',
  lat,
  lon,
});
/** 25 miles around the city's centre, as `recallFilterFor` draws it. */
const box = { minLat: 40.33, maxLat: 41.09, minLon: -74.5, maxLon: -73.5 };
const area = [{ region: 'NY', city: 'Gotham', box }];
const filter: RecallFilterSpec = { workModes: ['onsite'], countries: ['US'], areas: area };
const onsite = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => `metro-onsite-${String(i)}`);

const JOBS: readonly Seed[] = [
  // Thirty hybrid jobs of the city, nearer to the query than any on-site one.
  ...Array.from({ length: 30 }, (_, i) => ({
    key: `metro-hybrid-${String(i)}`,
    angle: 1.0 + i * 0.001,
    remoteType: 'hybrid',
    places: [{ ...gotham(40.71, -74.0), kind: 'hybrid' as const }],
  })),
  ...Array.from({ length: 6 }, (_, i) => ({
    key: `metro-onsite-${String(i)}`,
    angle: 1.2 + i * 0.001,
    remoteType: 'onsite',
    places: [gotham(40.7 + i * 0.01, -74.0)],
  })),
  // Across the state line, inside the radius: found by its coordinates.
  {
    key: 'metro-suburb',
    angle: 1.21,
    remoteType: 'onsite',
    places: [
      {
        kind: 'onsite',
        city: 'Bludhaven',
        region: 'US-NJ',
        country: 'US',
        lat: 40.74,
        lon: -74.17,
      },
    ],
  },
  // No coordinates: found by the city's name. Two places in the area: found once.
  { key: 'metro-named', angle: 1.22, remoteType: 'onsite', places: [gotham(null, null)] },
  {
    key: 'metro-twice',
    angle: 1.23,
    remoteType: 'onsite',
    places: [gotham(40.72, -74.01), gotham(40.75, -73.98)],
  },
  {
    key: 'metro-closed',
    angle: 1.19,
    remoteType: 'onsite',
    closed: true,
    places: [gotham(40.71, -74.0)],
  },
  // The same city name in the state, outside the radius, with coordinates: not in the area.
  { key: 'metro-far', angle: 1.18, remoteType: 'onsite', places: [gotham(43.0, -76.0)] },
  // Allowed by the filter and outside the area: the index brings it, not the exact search.
  { key: 'metro-no-place', angle: 1.24, remoteType: 'onsite' },
];
/** What the filter allows, nearest first; the last one has no place and comes from the index. */
const IN_AREA = [...onsite(6), 'metro-suburb', 'metro-named', 'metro-twice'];
const ALLOWED = [...IN_AREA, 'metro-no-place'];

describe.skipIf(DATABASE_URL === undefined)(
  'T-886: the jobs of a larger area are ranked exactly',
  () => {
    let tdb: TestDatabase;
    let data: DataAccess;
    const ids = new Map<string, string>();
    const id = (key: string): string => ids.get(key) ?? '';
    const keyOf = (jobId: string): string => [...ids].find(([, v]) => v === jobId)?.[0] ?? jobId;
    const sys = () => ({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }) as const;
    const recall = (limit: number, max?: number): Promise<string[]> =>
      data.withSystemTx(sys(), async (tx) =>
        (
          await recallJobs(tx, QUERY, {
            model: 'm',
            limit,
            filter,
            userId: USER,
            areaExactMax: max,
          })
        ).map((h) => keyOf(h.jobId)),
      );
    const exact = (limit: number, max?: number): Promise<string[] | null> =>
      data.withSystemTx(
        sys(),
        async (tx) =>
          (
            await areaExact(tx, QUERY, area, { model: 'm', limit, where: eligible(filter), max })
          )?.map((r) => keyOf(r.job_id)) ?? null,
      );

    beforeAll(async () => {
      tdb = await createTestDatabase();
      data = await loginDataAccess(tdb, 'worker', { max: 2 });
      // Each job is its own role, has rule-based fields and a vector.
      for (const j of JOBS) {
        const jobId = randomUUID();
        ids.set(j.key, jobId);
        await tdb.pool.query(
          `INSERT INTO jobs (id, title, terms_flags, external_id, content_hash, enrich_level,
             enrich_status, enriched_hash, remote_type, closed_at)
           VALUES ($1, $2, $3::jsonb, $2, 'h', 'basic', 'done', 'h', $4, $5)`,
          [
            jobId,
            j.key,
            JSON.stringify(TEST_TERMS_FLAGS),
            j.remoteType,
            j.closed === true ? new Date() : null,
          ],
        );
        await tdb.pool.query(
          `WITH r AS (INSERT INTO job_roles (primary_job_id) VALUES ($1) RETURNING id)
           UPDATE jobs SET role_id = (SELECT id FROM r) WHERE id = $1`,
          [jobId],
        );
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
    }, 120_000);
    afterAll(async () => {
      await data.close();
      await tdb.drop();
    });

    it('the half-precision vector is filled by the database on insert and on update, and nobody else can set it', async () => {
      const same = async (): Promise<boolean | undefined> =>
        (
          await tdb.pool.query<{ same: boolean }>(
            `SELECT half::text = vector::halfvec(1024)::text AS same FROM job_embeddings WHERE job_id = $1`,
            [id('metro-named')],
          )
        ).rows[0]?.same;
      expect(await same()).toBe(true);
      await tdb.pool.query(`UPDATE job_embeddings SET vector = $2::vector WHERE job_id = $1`, [
        id('metro-named'),
        at(1.225),
      ]);
      expect(await same()).toBe(true);
      await expect(
        tdb.pool.query(`UPDATE job_embeddings SET half = NULL WHERE job_id = $1`, [
          id('metro-named'),
        ]),
      ).rejects.toThrow(/can only be updated to DEFAULT/u);
    });

    it('nearest first, each job once, by coordinates or by name, never a closed job or one outside the radius', async () => {
      expect(await exact(200)).toEqual(IN_AREA);
    });

    it('when the other filters drop every one of the nearest it looked up, it ranks again with the filters first', async () => {
      // Limit 4: the nearest 20 of the area are looked up, and all of them are hybrid.
      expect(await exact(4)).toEqual(onsite(4));
    });

    it('an area with more located jobs than the limit is left to the index, which finds the same jobs here', async () => {
      expect(await exact(200, 5)).toBeNull();
      expect(await exact(200, 0)).toBeNull();
      const byIndex = await recall(1_000, 5);
      expect(byIndex.filter((k) => k.startsWith('metro-')).sort()).toEqual([...ALLOWED].sort());
    });

    it('the search returns the area ranked exactly and, from the index, the allowed jobs outside it, each once', async () => {
      const got = await recall(1_000);
      expect(new Set(got).size).toBe(got.length);
      expect([...got].sort()).toEqual([...ALLOWED].sort());
      // A short list holds the nearest of the area, and beside them the nearest outside it.
      expect((await recall(3)).sort()).toEqual([...onsite(3), 'metro-no-place'].sort());
    });
  },
);
