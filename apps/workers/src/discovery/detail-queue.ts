/**
 * T-821: the list step's part of one listing's write. Records are stored per source; the records
 * of a connector with a detail call go in list mode, so a posting already stored keeps the columns
 * its detail owns. The details the listing wants are queued in the same (fenced) transaction,
 * after the jobs they belong to exist.
 */
import {
  enqueueDetails,
  notifyCrawlDue,
  upsertDiscoveredJobs,
  type DiscoveredJob,
  type Tx,
} from '@autopilot/db';
import type { JobRecord, JobSink, RefreshWrite } from '@autopilot/sources';

type SourceId = (key: string) => string;

export async function storeListedJobs(
  tx: Tx,
  input: {
    readonly boardId: string;
    readonly sourceId: SourceId;
    readonly jobs: readonly JobRecord[];
    readonly toDiscovered: (j: JobRecord) => DiscoveredJob;
    /** The listing was cut short (T-826): every posting on it is marked on its own. */
    readonly touch: boolean;
  },
): Promise<void> {
  // One upsert per source and mode: a connector either has a detail call or it has not.
  const groups = new Map<string, JobRecord[]>();
  for (const j of input.jobs) {
    const key = `${j.sourceKey}\u0000${(j.detailAdds ?? ['whole']).join(',')}`;
    groups.set(key, [...(groups.get(key) ?? []), j]);
  }
  for (const list of groups.values()) {
    const first = list[0];
    if (first === undefined) continue;
    await upsertDiscoveredJobs(tx, {
      sourceId: input.sourceId(first.sourceKey),
      boardId: input.boardId,
      jobs: list.map(input.toDiscovered),
      detailAdds: first.detailAdds,
      touch: input.touch,
    });
  }
}

export async function queueListedDetails(
  tx: Tx,
  input: { readonly boardId: string; readonly sourceId: SourceId; readonly write: RefreshWrite },
): Promise<number> {
  const bySource = new Map<string, NonNullable<RefreshWrite['details']>[number][]>();
  for (const w of input.write.details ?? []) {
    bySource.set(w.sourceKey, [...(bySource.get(w.sourceKey) ?? []), w]);
  }
  let queued = 0;
  for (const [key, wants] of bySource) {
    queued += await enqueueDetails(tx, {
      boardId: input.boardId,
      sourceId: input.sourceId(key),
      entries: wants.map((w) => ({
        externalId: w.externalId,
        listingHash: w.listingHash,
        ref: w.ref,
        reason: w.reason,
      })),
    });
  }
  // Idle lanes, of this worker and the others, hear that there are details to read.
  if (queued > 0) await notifyCrawlDue(tx);
  return queued;
}

/** The detail wants the unfenced sink was handed, as the write takes them. */
export function detailsPart(
  listing: Parameters<JobSink['upsert']>[3],
): Pick<RefreshWrite, 'details'> {
  return listing?.details === undefined ? {} : { details: listing.details };
}
