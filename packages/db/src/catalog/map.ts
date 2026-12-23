/**
 * Maps a cleaned, level-free posting title onto the catalog (T-306 section 3.1). A title maps only
 * when the best hit is confident and clearly ahead of the best hit in another family; otherwise it
 * stays unmapped and T-309 falls back to text similarity.
 */
import type { Tx } from '../tx.js';
import { searchTitlesMany, type TitleHit } from './search.js';

/** Calibrated in map.int.test.ts: precision >= 0.95 on the labelled set at this value. */
export const TITLE_MATCH_MIN = 1.1;
export const TITLE_MATCH_MARGIN = 0.05;

export interface TitleMapping {
  readonly titleId: string;
  readonly score: number;
}

function pick(hits: readonly TitleHit[]): TitleMapping | null {
  const top = hits[0];
  if (top === undefined || top.score < TITLE_MATCH_MIN) return null;
  const rival = hits.find((h) => h.familyId !== top.familyId);
  if (rival !== undefined && top.score - rival.score < TITLE_MATCH_MARGIN) return null;
  return { titleId: top.id, score: top.score };
}

export async function mapTitleToCatalog(tx: Tx, query: string): Promise<TitleMapping | null> {
  return (await mapTitlesToCatalog(tx, [query])).get(query) ?? null;
}

/** T-714 §5: `mapTitleToCatalog` for a whole pass in one statement. */
export async function mapTitlesToCatalog(
  tx: Tx,
  queries: readonly string[],
): Promise<Map<string, TitleMapping | null>> {
  const hits = await searchTitlesMany(tx, queries, { limit: 10 });
  return new Map([...hits].map(([q, h]) => [q, pick(h)]));
}
