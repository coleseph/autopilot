/**
 * The rows that the start page's word lists are built from (T-866 D2): the title catalogue and the
 * US rows of `geo_places`. Public data (S0), read when the API starts and once a day after that. The
 * visitor's words never come near these queries.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface StartTitleRow {
  readonly id: string;
  readonly title: string;
  /** For an alias row, the canonical title that search shows instead. */
  readonly canonicalTitle: string | null;
  readonly family: string | null;
}

export interface StartPlaceRow {
  readonly id: string;
  readonly name: string;
  readonly asciiName: string;
  readonly region: string | null;
  readonly country: string;
  readonly population: number;
  readonly altNames: readonly string[];
}

export async function loadStartLexiconRows(
  tx: Tx,
): Promise<{ titles: StartTitleRow[]; places: StartPlaceRow[] }> {
  const titles = await tx.execute<{
    id: string;
    title: string;
    canonical: string | null;
    family: string | null;
  }>(sql`
    SELECT id::text, title, family_id::text AS family,
           CASE WHEN source = 'overlay-alias' THEN synonyms ->> 0 ELSE NULL END AS canonical
      FROM title_catalog`);
  const places = await tx.execute<{
    id: string;
    name: string;
    ascii_name: string;
    region: string | null;
    country: string;
    population: number | null;
    alt_names: string[] | null;
  }>(sql`
    SELECT id::text, name, ascii_name, region, country, population, alt_names
      FROM geo_places
     WHERE country = 'US'`);
  return {
    titles: titles.rows.map((r) => ({
      id: r.id,
      title: r.title,
      canonicalTitle: r.canonical,
      family: r.family,
    })),
    places: places.rows.map((r) => ({
      id: r.id,
      name: r.name,
      asciiName: r.ascii_name,
      region: r.region,
      country: r.country,
      population: r.population ?? 0,
      altNames: r.alt_names ?? [],
    })),
  };
}
