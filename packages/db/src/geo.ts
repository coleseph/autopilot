/**
 * Offline gazetteer (T-306 section 2.3): GeoNames cities15000 (CC BY 4.0) in geo_places, and the
 * lookup that feeds the pure location parser. No geocoding API: nothing about a place leaves us.
 * Attribution: "Contains data from GeoNames (geonames.org), CC BY 4.0" (README and about page).
 */
import { createGeoIndex, foldPlace, type GeoIndex, type GeoPlace } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export const GEONAMES_ATTRIBUTION = 'Contains data from GeoNames (geonames.org), CC BY 4.0';

export interface GeoRow {
  readonly name: string;
  readonly asciiName: string;
  readonly region: string | null;
  readonly country: string;
  readonly lat: number;
  readonly lon: number;
  readonly population: number;
  readonly altNames: readonly string[];
}

/** GeoNames admin1 codes for Canada are numeric; ISO 3166-2 uses letters. */
const CA_ADMIN1: Readonly<Record<string, string>> = {
  '01': 'AB',
  '02': 'BC',
  '03': 'MB',
  '04': 'NB',
  '05': 'NL',
  '07': 'NS',
  '08': 'ON',
  '09': 'PE',
  '10': 'QC',
  '11': 'SK',
  '12': 'YT',
  '13': 'NT',
  '14': 'NU',
};

const MAX_ALT_NAMES = 40;

/** Parses GeoNames tab-separated rows (cities15000.txt layout). Bad rows are skipped, not fatal. */
export function parseGeoNames(text: string): GeoRow[] {
  const rows: GeoRow[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const c = line.split('\t');
    const [, name, ascii, alts, lat, lon, , , country, , admin1, , , , pop] = c;
    if (name === undefined || ascii === undefined || country === undefined) continue;
    const la = Number(lat);
    const lo = Number(lon);
    if (!Number.isFinite(la) || !Number.isFinite(lo) || country.length !== 2) continue;
    const a1 = admin1 === undefined || admin1 === '' ? null : admin1;
    const sub = a1 === null ? null : country === 'CA' ? (CA_ADMIN1[a1] ?? null) : a1;
    rows.push({
      name,
      asciiName: ascii,
      region: sub === null ? null : `${country}-${sub}`,
      country,
      lat: la,
      lon: lo,
      population: Number.parseInt(pop ?? '0', 10) || 0,
      altNames: (alts ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '' && s.length <= 60)
        .slice(0, MAX_ALT_NAMES),
    });
  }
  return rows;
}

/** Anything with pg's `query`: a pool, a client or a test connection. */
export interface PgQueryable {
  query(text: string, values?: unknown[]): Promise<{ rowCount: number | null }>;
}

/** Idempotent bulk load (one jsonb parameter per chunk). Run as the worker or migrator role. */
export async function seedGeoPlaces(
  db: PgQueryable,
  rows: readonly GeoRow[],
  chunk = 2_000,
): Promise<number> {
  let n = 0;
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk).map((r) => ({
      name: r.name,
      ascii_name: r.asciiName,
      region: r.region,
      country: r.country,
      lat: r.lat,
      lon: r.lon,
      population: r.population,
      alt_names: [...r.altNames],
    }));
    const res = await db.query(
      `INSERT INTO geo_places (name, ascii_name, region, country, lat, lon, population, alt_names)
       SELECT DISTINCT ON (ascii_name, coalesce(region, ''), country, lat, lon)
              name, ascii_name, region, country, lat, lon, population, alt_names
         FROM jsonb_to_recordset($1::jsonb) AS x(
           name text, ascii_name text, region text, country text, lat double precision,
           lon double precision, population integer, alt_names text[])
       ON CONFLICT (ascii_name, (coalesce(region, '')), country, lat, lon) DO UPDATE
         SET population = EXCLUDED.population, alt_names = EXCLUDED.alt_names, name = EXCLUDED.name`,
      [JSON.stringify(part)],
    );
    n += res.rowCount ?? 0;
  }
  return n;
}

type PlaceRow = {
  id: string;
  name: string;
  ascii_name: string;
  region: string | null;
  country: string;
  lat: number;
  lon: number;
  population: number | null;
  alt_names: string[] | null;
};

/** Gazetteer rows whose name or alternate name is one of `names` (already folded). */
export async function loadGeoIndex(tx: Tx, names: readonly string[]): Promise<GeoIndex> {
  if (names.length === 0) return createGeoIndex([]);
  const wanted = [...new Set(names.map(foldPlace))];
  const res = await tx.execute<PlaceRow>(sql`
    WITH w AS (SELECT jsonb_array_elements_text(${JSON.stringify(wanted)}::jsonb) AS n)
    SELECT p.id, p.name, p.ascii_name, p.region, p.country, p.lat::float8 AS lat,
           p.lon::float8 AS lon, p.population, p.alt_names
      FROM geo_places p
     WHERE lower(p.ascii_name) IN (SELECT n FROM w)
        OR lower(p.name) IN (SELECT n FROM w)
        OR EXISTS (SELECT 1 FROM unnest(p.alt_names) a WHERE lower(a) IN (SELECT n FROM w))`);
  const places = res.rows.map((r): GeoPlace & { altNames: readonly string[] } => ({
    id: r.id,
    name: r.name,
    asciiName: r.ascii_name,
    region: r.region,
    country: r.country,
    lat: r.lat,
    lon: r.lon,
    population: r.population ?? 0,
    altNames: r.alt_names ?? [],
  }));
  return createGeoIndex(places);
}
