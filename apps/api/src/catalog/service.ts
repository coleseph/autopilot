/** Catalog use cases: handlers call these, never the database directly (doc 06 section 1). */
import type { TitleSearchResult } from '@autopilot/contracts';
import { searchTitles, type Tx } from '@autopilot/db';
import { attributionFor } from './attribution.js';

/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface CatalogService {
  /** Runs in the route's user transaction (transactions do not nest). */
  searchTitles(tx: UserTx, query: string, limit?: number): Promise<TitleSearchResult>;
}

export function createCatalogService(): CatalogService {
  return {
    async searchTitles(tx, query, limit) {
      const hits = await searchTitles(tx as Tx, query, limit === undefined ? {} : { limit });
      return {
        hits: hits.map((h) => ({
          id: h.id,
          title: h.title,
          familyId: h.familyId,
          familyName: h.familyName,
          onetCode: h.onetCode,
          seniority: h.seniority,
          attribution: h.attribution,
        })),
        attributions: attributionFor(
          hits.flatMap((h) => (h.attribution === null ? [] : [h.attribution])),
        ),
      };
    },
  };
}
