/**
 * Turns one listing into what a refresh stores (T-822): a record for every posting that can be
 * read, a quarantine entry for every one that cannot, and the counts the outcome reports.
 *
 * T-821: the list step makes no detail call. A posting of a connector with a detail is stored from
 * its list entry, and the detail it wants (new, changed, or the day's sweep bucket, T-714 §4) is
 * returned in `wants`: the sink queues those in the listing's own transaction, and the detail loop
 * reads them afterwards. So a refresh costs the list call whatever the board's size.
 */
import { sweepBucketOf } from './cadence.js';
import type {
  BoardRef,
  DiscoveryClient,
  JobRecord,
  RawPosting,
  RejectedEntry,
  SourceConnector,
} from './connector.js';
import type { DetailRef } from './detail.js';
import {
  buildJobRecord,
  type LinkProbe,
  type QuarantinedPosting,
  type RepairCode,
} from './posting-repair.js';

/** A listed posting whose list entry is unchanged: the sink only marks it seen (T-714 §4). */
export interface UnchangedPosting {
  readonly sourceKey: string;
  readonly externalId: string;
  readonly listingHash: string;
}

/** A posting whose detail is to be read after the listing is stored (T-821 D1). */
export interface DetailWant {
  readonly sourceKey: string;
  readonly externalId: string;
  readonly listingHash: string;
  readonly reason: 'new' | 'changed' | 'sweep';
  readonly ref: DetailRef;
}

export interface CollectedPostings {
  readonly jobs: JobRecord[];
  readonly unchanged: UnchangedPosting[];
  readonly quarantined: QuarantinedPosting[];
  /** T-821: the details this listing wants read. */
  readonly wants: DetailWant[];
  /** How many details were queued (`wants.length`). */
  readonly details: number;
  /** Postings stored after at least one repair. */
  readonly repaired: number;
  /** Every repair made, by code. */
  readonly repairs: Partial<Record<RepairCode, number>>;
  /** Postings that could not be read at all: the quarantined ones and entries with no id. */
  readonly bad: number;
}

export interface CollectOptions {
  /** externalId -> stored listing hash, for connectors with a detail call. */
  readonly known: ReadonlyMap<string, string>;
  /** The detail sweep bucket due on this refresh, or null. */
  readonly sweepBucket: number | null;
  readonly probe?: LinkProbe | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * What a listed posting of a detail connector needs: nothing (unchanged), a sweep of its stored
 * detail, or to be stored again from the list with its detail queued.
 */
function detailNeed(
  posting: RawPosting,
  hash: string,
  opts: CollectOptions,
): 'unchanged' | 'sweep' | 'new' | 'changed' {
  const stored = opts.known.get(posting.externalId);
  if (stored === undefined) return 'new';
  if (stored !== hash) return 'changed';
  return opts.sweepBucket !== null && sweepBucketOf(posting.externalId) === opts.sweepBucket
    ? 'sweep'
    : 'unchanged';
}

/** The rejected list entries that still have an id: those can be set aside by name. */
function rejectedAside(
  sourceKey: string,
  rejected: readonly RejectedEntry[],
): QuarantinedPosting[] {
  return rejected.flatMap((r) =>
    r.externalId === undefined
      ? []
      : [
          {
            sourceKey,
            externalId: r.externalId,
            reason: 'entry_unreadable' as const,
            path: r.path,
          },
        ],
  );
}

export async function collectPostings(
  connector: SourceConnector,
  client: DiscoveryClient,
  board: BoardRef,
  listed: {
    readonly hashed: readonly { readonly posting: RawPosting; readonly hash: string }[];
    readonly rejected: readonly RejectedEntry[];
  },
  opts: CollectOptions,
): Promise<CollectedPostings> {
  const sourceKey = connector.source.key;
  const detail = connector.detail;
  const out: CollectedPostings & { details: number; repaired: number; bad: number } = {
    jobs: [],
    unchanged: [],
    quarantined: [],
    wants: [],
    details: 0,
    repaired: 0,
    repairs: {},
    bad: 0,
  };
  out.bad += listed.rejected.length;
  out.quarantined.push(...rejectedAside(sourceKey, listed.rejected));
  for (const { posting, hash } of listed.hashed) {
    const need = detail === undefined ? null : detailNeed(posting, hash, opts);
    const want = (reason: DetailWant['reason']): void => {
      if (detail === undefined) return;
      const ref = detail.ref(posting, board);
      out.wants.push({ sourceKey, externalId: posting.externalId, listingHash: hash, reason, ref });
    };
    if (need === 'unchanged' || need === 'sweep') {
      out.unchanged.push({ sourceKey, externalId: posting.externalId, listingHash: hash });
      if (need === 'sweep') want('sweep');
      continue;
    }
    const built = await buildJobRecord(connector, posting, board, hash, opts);
    if ('quarantine' in built) {
      out.bad += 1;
      out.quarantined.push({ sourceKey, externalId: posting.externalId, ...built.quarantine });
      continue;
    }
    if (built.repairs.length > 0) out.repaired += 1;
    for (const code of built.repairs) out.repairs[code] = (out.repairs[code] ?? 0) + 1;
    // The record says which columns its detail owns, so the store keeps them on a changed posting.
    out.jobs.push(
      detail === undefined ? built.record : { ...built.record, detailAdds: detail.adds },
    );
    if (need !== null) want(need);
  }
  out.details = out.wants.length;
  return out;
}
