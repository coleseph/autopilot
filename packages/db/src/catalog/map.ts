/**
 * Maps a cleaned, level-free posting title onto the catalog (T-306 section 3.1). A title maps only
 * when the best hit is confident and clearly ahead of the best hit in another family; otherwise it
 * stays unmapped and T-309 falls back to text similarity.
 */
import type { Tx } from '../tx.js';
import { searchTitles } from './search.js';

/** Calibrated in map.int.test.ts: precision >= 0.95 on the labelled set at this value. */
export const TITLE_MATCH_MIN = 1.1;
export const TITLE_MATCH_MARGIN = 0.05;

export interface TitleMapping {
  readonly titleId: string;
  readonly score: number;
}

export async function mapTitleToCatalog(tx: Tx, query: string): Promise<TitleMapping | null> {
  const hits = await searchTitles(tx, query, { limit: 10 });
  const top = hits[0];
  if (top === undefined || top.score < TITLE_MATCH_MIN) return null;
  const rival = hits.find((h) => h.familyId !== top.familyId);
  if (rival !== undefined && top.score - rival.score < TITLE_MATCH_MARGIN) return null;
  return { titleId: top.id, score: top.score };
}
