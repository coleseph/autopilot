/**
 * T-822: the quarantine part of one listing's write. A posting the listing names but that could not
 * be read is still on the board: it gets a `posting_quarantine` row, and an open job it stands for
 * is seen now, so the closure check that follows never closes it. A posting that reads again, or
 * that a complete listing no longer names, loses its row.
 */
import { recordQuarantine, type Tx } from '@autopilot/db';
import type { JobSink, QuarantinedPosting, RefreshWrite } from '@autopilot/sources';

export async function writeQuarantine(
  tx: Tx,
  input: {
    readonly boardId: string;
    /** Source key to `job_sources.id`; throws for a source that is not registered. */
    readonly sourceId: (key: string) => string;
    readonly write: RefreshWrite;
  },
): Promise<void> {
  const { write } = input;
  const aside = new Map<string, QuarantinedPosting[]>();
  const read = new Map<string, string[]>();
  for (const q of write.quarantined ?? []) {
    aside.set(q.sourceKey, [...(aside.get(q.sourceKey) ?? []), q]);
  }
  for (const p of [...write.jobs, ...write.unchanged]) {
    const ids = read.get(p.sourceKey) ?? [];
    ids.push(p.externalId);
    read.set(p.sourceKey, ids);
  }
  for (const key of new Set([...read.keys(), ...aside.keys()])) {
    await recordQuarantine(tx, {
      boardId: input.boardId,
      sourceId: input.sourceId(key),
      aside: aside.get(key) ?? [],
      readIds: read.get(key) ?? [],
      complete: write.complete,
    });
  }
}

/** What the sink was told about the listing, as the write takes it: complete unless said otherwise. */
export function listingPart(
  listing: Parameters<JobSink['upsert']>[3],
): Pick<RefreshWrite, 'complete' | 'quarantined'> {
  return {
    complete: listing?.complete ?? true,
    ...(listing?.quarantined === undefined ? {} : { quarantined: listing.quarantined }),
  };
}
