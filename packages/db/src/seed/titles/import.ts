/** Idempotent loader for the title catalog (T-201). Run as the worker or migrator role. */
import type pg from 'pg';
import { buildCatalogPlan, type CatalogPlan } from './plan.js';
import type { OnetTitle } from './onet.js';

const BATCH = 5000;

export interface ImportResult {
  readonly families: number;
  readonly seniorityLevels: number;
  readonly titles: number;
}

async function upsertFamilies(
  client: pg.PoolClient,
  plan: CatalogPlan,
): Promise<Map<string, string>> {
  await client.query(
    `INSERT INTO title_families (name, track)
     SELECT * FROM unnest($1::text[], $2::text[])
     ON CONFLICT (name) DO UPDATE SET track = EXCLUDED.track
       WHERE title_families.track IS DISTINCT FROM EXCLUDED.track`,
    [plan.families.map((f) => f.name), plan.families.map((f) => f.track)],
  );
  const { rows } = await client.query<{ id: string; name: string }>(
    'SELECT id, name FROM title_families',
  );
  return new Map(rows.map((r) => [r.name, r.id]));
}

async function upsertSeniority(client: pg.PoolClient, plan: CatalogPlan): Promise<void> {
  await client.query(
    `INSERT INTO seniority_levels (key, label, rank, track)
     SELECT * FROM unnest($1::text[], $2::text[], $3::int[], $4::text[])
     ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, rank = EXCLUDED.rank, track = EXCLUDED.track
       WHERE (seniority_levels.label, seniority_levels.rank, seniority_levels.track)
             IS DISTINCT FROM (EXCLUDED.label, EXCLUDED.rank, EXCLUDED.track)`,
    [
      plan.seniority.map((s) => s.key),
      plan.seniority.map((s) => s.label),
      plan.seniority.map((s) => s.rank),
      plan.seniority.map((s) => s.track),
    ],
  );
}

async function upsertTitles(
  client: pg.PoolClient,
  plan: CatalogPlan,
  familyIds: Map<string, string>,
): Promise<void> {
  const familyId = (name: string): string => {
    const id = familyIds.get(name);
    if (id === undefined) throw new Error(`family not loaded: ${name}`);
    return id;
  };
  for (let i = 0; i < plan.titles.length; i += BATCH) {
    const slice = plan.titles.slice(i, i + BATCH);
    await client.query(
      `INSERT INTO title_catalog (title, normalized, onet_code, family_id, synonyms, source, attribution)
       SELECT t, n, c, f::uuid, s::jsonb, src, a
       FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
         AS x(t, n, c, f, s, src, a)
       ON CONFLICT ON CONSTRAINT title_catalog_title_source_key DO UPDATE SET
         title = EXCLUDED.title, family_id = EXCLUDED.family_id, synonyms = EXCLUDED.synonyms,
         attribution = EXCLUDED.attribution
       WHERE (title_catalog.title, title_catalog.family_id, title_catalog.synonyms, title_catalog.attribution)
             IS DISTINCT FROM (EXCLUDED.title, EXCLUDED.family_id, EXCLUDED.synonyms, EXCLUDED.attribution)`,
      [
        slice.map((t) => t.title),
        slice.map((t) => t.normalized),
        slice.map((t) => t.onetCode),
        slice.map((t) => familyId(t.familyName)),
        slice.map((t) => JSON.stringify(t.synonyms)),
        slice.map((t) => t.source),
        slice.map((t) => t.attribution),
      ],
    );
  }
}

/**
 * Loads families, seniority levels and titles in one transaction. Safe to re-run: a row that already
 * holds the same values is not written again, and nothing is deleted.
 */
export async function importTitleCatalog(
  pool: pg.Pool,
  onet: readonly OnetTitle[] = [],
): Promise<ImportResult> {
  const plan = buildCatalogPlan(onet);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const familyIds = await upsertFamilies(client, plan);
    await upsertSeniority(client, plan);
    await upsertTitles(client, plan, familyIds);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return {
    families: plan.families.length,
    seniorityLevels: plan.seniority.length,
    titles: plan.titles.length,
  };
}
