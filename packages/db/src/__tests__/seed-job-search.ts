/**
 * Seeds the search read model in bulk SQL (T-961 AC 2): roles, their primary postings and one
 * `job_search` row each, with the shapes real data has (a few common title words and many rare
 * ones, places by population, 40% stated pay). Shared by the EXPLAIN test (a few thousand rows)
 * and the benchmark. Test and benchmark databases only.
 */
import type pg from 'pg';
import { TEST_TERMS_FLAGS } from './db.js';

export interface JobSearchSeed {
  readonly roles: number;
  readonly places: number;
  readonly companies: number;
}

export interface JobSearchSeeded {
  readonly placeIds: string[];
  readonly companyIds: string[];
}

const WORDS = 60;

export async function seedJobSearch(pool: pg.Pool, seed: JobSearchSeed): Promise<JobSearchSeeded> {
  const q = (text: string, values: unknown[] = []) => pool.query(text, values);
  // A second seeding on the same pool (new arrivals after a first batch) starts clean.
  await q('DROP TABLE IF EXISTS pg_temp.seed_roles');
  await q(`INSERT INTO companies (name) SELECT 'Bench Co ' || g FROM generate_series(1, $1) g`, [
    seed.companies,
  ]);
  await q(
    `INSERT INTO geo_places (name, ascii_name, region, country, lat, lon, population)
     SELECT 'Place ' || g, 'Place ' || g, 'US-X', 'US', 25 + random() * 23, -124 + random() * 57,
            (1000000 / g)::int
     FROM generate_series(1, $1) g`,
    [seed.places],
  );
  // Roles and primary postings first, so the search rows can point at both.
  await q(
    `CREATE TEMP TABLE seed_roles AS
    SELECT g AS n, gen_random_uuid() AS role_id, gen_random_uuid() AS job_id,
           floor(power(random(), 3) * ${WORDS})::int AS w1, floor(power(random(), 3) * ${WORDS})::int AS w2
    FROM generate_series(1, $1) g`,
    [seed.roles],
  );
  await q(`INSERT INTO job_roles (id, open) SELECT role_id, true FROM seed_roles`);
  await q(
    `INSERT INTO jobs (id, title, terms_flags, role_id, source_tier, first_seen_at, last_seen_at,
                       content_changed_at)
     SELECT job_id, 'word' || w1 || ' word' || w2 || ' engineer', $1::jsonb, role_id, 'company_site',
            now() - (n % 30) * interval '1 day', now(), now()
     FROM seed_roles`,
    [JSON.stringify(TEST_TERMS_FLAGS)],
  );
  await q(
    `UPDATE job_roles r SET primary_job_id = s.job_id FROM seed_roles s WHERE r.id = s.role_id`,
  );
  await q(
    `INSERT INTO job_search (role_id, primary_job_id, company_id, doc, seniority, remote_type,
                             pay_min_annual, pay_max_annual, pay_currency, place_ids, countries,
                             source_tiers, source_keys, first_listed_at, sponsorship, content_hash)
     SELECT s.role_id, s.job_id, (SELECT id FROM companies ORDER BY id OFFSET (s.n % $1) LIMIT 1),
            to_tsvector('english', 'word' || s.w1 || ' word' || s.w2 || ' engineer role description'),
            (ARRAY['junior','mid','senior','staff','principal'])[1 + s.n % 5],
            (ARRAY['onsite','hybrid','remote'])[1 + s.n % 3],
            CASE WHEN s.n % 5 < 2 THEN 60000 + (s.n % 100) * 1000 END,
            CASE WHEN s.n % 5 < 2 THEN 90000 + (s.n % 100) * 1500 END,
            CASE WHEN s.n % 5 < 2 THEN 'USD' END,
            ARRAY[(SELECT id FROM geo_places ORDER BY id OFFSET floor(power(random(), 2) * $2)::int LIMIT 1)],
            ARRAY['US'], ARRAY['company_site'], ARRAY['bench'],
            now() - (s.n % 30) * interval '1 day', 'unknown', 'h' || s.n
     FROM seed_roles s`,
    [seed.companies, seed.places],
  );
  await q('ANALYZE job_search');
  await q('ANALYZE jobs');
  const places = await q('SELECT id FROM geo_places ORDER BY population DESC, id');
  const companies = await q('SELECT id FROM companies ORDER BY id');
  return {
    placeIds: places.rows.map((r: { id: string }) => r.id),
    companyIds: companies.rows.map((r: { id: string }) => r.id),
  };
}
