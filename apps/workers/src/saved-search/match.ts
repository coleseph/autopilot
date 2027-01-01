/**
 * The `saved_search.match` scheduled job (T-963 part 2). New jobs are matched to saved searches as
 * they arrive: each run takes one ceiling (the newest indexed role) and brings every live search up
 * to it, the furthest behind first, in batches that each commit with their own audit row. A search
 * looks only at the roles indexed since it last looked, so the work follows the new jobs, not the
 * number of jobs. Whatever is left when the signal aborts or the batches run out rolls to the next
 * run. Nothing here reads a search's name; the alerts it records are the only output.
 */
import { dueSavedSearches, indexCeiling, matchSavedSearch, type DataAccess } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';

/** Searches handled in one transaction. */
export const SAVED_SEARCH_BATCH = 500;
/** 40 × 500 = 20,000 searches per run. */
export const SAVED_SEARCH_MAX_BATCHES = 40;

export interface SavedSearchMatchDeps {
  readonly data: DataAccess;
  readonly now?: () => Date;
  readonly batch?: number;
  readonly maxBatches?: number;
}

export interface SavedSearchMatchSummary {
  readonly batches: number;
  readonly searches: number;
  readonly skipped: number;
  readonly alerts: number;
}

export async function runSavedSearchMatch(
  deps: SavedSearchMatchDeps,
  opts: { readonly signal?: AbortSignal } = {},
): Promise<SavedSearchMatchSummary> {
  const batch = deps.batch ?? SAVED_SEARCH_BATCH;
  const maxBatches = deps.maxBatches ?? SAVED_SEARCH_MAX_BATCHES;
  const trace = currentOrigin();
  const request = {
    scope: 'saved_search_match',
    reason: 'match new jobs to saved searches',
    trace,
  } as const;
  const ceiling = await deps.data.withSystemTx(request, (tx) => indexCeiling(tx));
  let batches = 0;
  let searches = 0;
  let alerts = 0;
  let skipped = 0;
  while (batches < maxBatches && opts.signal?.aborted !== true) {
    const out = await deps.data.withSystemTx(request, async (tx) => {
      const due = await dueSavedSearches(tx, ceiling, batch);
      let added = 0;
      for (const s of due.searches)
        added += await matchSavedSearch(tx, s, ceiling, (deps.now ?? (() => new Date()))());
      return { due: due.searches.length + due.skipped, skipped: due.skipped, added };
    });
    if (out.due === 0) break;
    batches += 1;
    searches += out.due;
    skipped += out.skipped;
    alerts += out.added;
    if (out.due < batch) break;
  }
  return { batches, searches, skipped, alerts };
}
