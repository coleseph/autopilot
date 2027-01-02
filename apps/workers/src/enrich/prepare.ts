/**
 * The rule-based reading of postings (T-306 section 3, T-824): title, level, place, work type and
 * pay, and the catalog title they map to. No model is involved. Both the rules step and the model
 * pass read postings through this one function, so a job's fields never depend on which of them wrote
 * it last.
 */
import {
  normalizeJob,
  placeNamesNeeded,
  type GeoIndex,
  type GeoPlace,
  type NormalizedJobFields,
} from '@autopilot/core';
import {
  loadGeoIndex,
  mapTitlesToCatalog,
  type PendingJob,
  type TitleMapping,
  type Tx,
} from '@autopilot/db';
import { breathe } from '../processing/drain.js';

export interface PreparedJob {
  readonly job: PendingJob;
  readonly norm: NormalizedJobFields;
  readonly title: TitleMapping | null;
}

/** Names kept at most; past it the memory starts over, so a run of any length stays flat. */
const MEMORY_LIMIT = 20_000;

/**
 * What one run has already looked up: postings repeat the same few thousand cities and titles, and
 * each of those lookups is a search over the gazetteer or the title catalog.
 */
export interface LookupMemory {
  readonly places: Map<string, readonly GeoPlace[]>;
  readonly titles: Map<string, TitleMapping | null>;
}
export const lookupMemory = (): LookupMemory => ({ places: new Map(), titles: new Map() });

async function geoFor(
  tx: Tx,
  jobs: readonly PendingJob[],
  memory: LookupMemory,
): Promise<GeoIndex> {
  // Already folded, as `find` expects them.
  const names = placeNamesNeeded(jobs.flatMap((j) => (j.location === null ? [] : [j.location])));
  if (memory.places.size > MEMORY_LIMIT) memory.places.clear();
  const missing = [...new Set(names)].filter((n) => !memory.places.has(n));
  if (missing.length > 0) {
    const found = await loadGeoIndex(tx, missing);
    for (const n of missing) memory.places.set(n, found.find(n));
  }
  const batch = new Map(names.map((n) => [n, memory.places.get(n) ?? []]));
  return { find: (name) => batch.get(name) ?? [] };
}

async function titlesFor(
  tx: Tx,
  queries: readonly string[],
  memory: LookupMemory,
): Promise<Map<string, TitleMapping | null>> {
  const wanted = [...new Set(queries)].filter((q) => q !== '');
  if (memory.titles.size > MEMORY_LIMIT) memory.titles.clear();
  const missing = wanted.filter((q) => !memory.titles.has(q));
  if (missing.length > 0) {
    for (const [q, hit] of await mapTitlesToCatalog(tx, missing)) memory.titles.set(q, hit);
  }
  return new Map(wanted.map((q) => [q, memory.titles.get(q) ?? null]));
}

export async function prepareJobs(
  tx: Tx,
  jobs: readonly PendingJob[],
  memory: LookupMemory = lookupMemory(),
): Promise<PreparedJob[]> {
  const geo = await geoFor(tx, jobs, memory);
  const read: { job: PendingJob; norm: NormalizedJobFields }[] = [];
  for (const [i, job] of jobs.entries()) {
    if (i % 25 === 24) await breathe();
    read.push({
      job,
      norm: normalizeJob(
        {
          title: job.title,
          locations: job.location === null || job.location === '' ? [] : [job.location],
          workplace: job.remoteType,
          description: job.descriptionText,
          comp: {
            min: job.compMin ?? undefined,
            max: job.compMax ?? undefined,
            currency: job.compCurrency ?? undefined,
            period: job.compPeriod ?? undefined,
            original:
              job.payOrigMin !== null && job.payOrigMax !== null
                ? { min: job.payOrigMin, max: job.payOrigMax }
                : undefined,
          },
        },
        geo,
      ),
    });
  }
  const titles = await titlesFor(
    tx,
    read.map((r) => r.norm.catalogQuery),
    memory,
  );
  return read.map((r) => ({
    ...r,
    title: r.norm.catalogQuery === '' ? null : (titles.get(r.norm.catalogQuery) ?? null),
  }));
}
