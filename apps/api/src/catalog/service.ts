/** Catalog use cases: handlers call these, never the database directly (doc 06 section 1). */
import { searchTitles, type DataAccess, type TitleHit } from '@autopilot/db';
import { attributionFor, type AttributionNotice } from './attribution.js';

export interface TitleSearchResult {
  readonly hits: readonly TitleHit[];
  /** Notices the caller must display next to these hits (T-201 AC3). */
  readonly attributions: readonly AttributionNotice[];
}

export interface CatalogService {
  searchTitles(userId: string, query: string, limit?: number): Promise<TitleSearchResult>;
}

export function createCatalogService(access: DataAccess): CatalogService {
  return {
    async searchTitles(userId, query, limit) {
      const hits = await access.withUserTx(userId, (tx) =>
        searchTitles(tx, query, limit === undefined ? {} : { limit }),
      );
      return { hits, attributions: attributionFor(hits.map((h) => h.attribution)) };
    },
  };
}
