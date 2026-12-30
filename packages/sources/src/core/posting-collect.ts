/**
 * Turns one listing into what a refresh stores (T-822): a record for every posting that can be
 * read, a quarantine entry for every one that cannot, and the counts the outcome reports. Detail is
 * fetched only for new, changed or swept postings (T-714 §4). A detail answer that cannot be read
 * costs that posting its form and pay, never the posting or the board; a detail call that fails in
 * any other way (the network, the budget, an abort) still fails the refresh, as before.
 */
import { z } from 'zod';
import { sweepBucketOf } from './cadence.js';
import type {
  BoardRef,
  DiscoveryClient,
  JobRecord,
  RawPosting,
  RejectedEntry,
  SourceConnector,
} from './connector.js';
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

export interface CollectedPostings {
  readonly jobs: JobRecord[];
  readonly unchanged: UnchangedPosting[];
  readonly quarantined: QuarantinedPosting[];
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

const UNREADABLE_CODES = new Set(['bad_json', 'not_json']);

/** A detail answer that arrived but has a shape or a body we cannot read. */
function unreadable(err: unknown): boolean {
  if (err instanceof z.ZodError) return true;
  if (!(err instanceof Error) || err.name !== 'ConnectorError') return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && UNREADABLE_CODES.has(code);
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
  const out: CollectedPostings & { details: number; repaired: number; bad: number } = {
    jobs: [],
    unchanged: [],
    quarantined: [],
    details: 0,
    repaired: 0,
    repairs: {},
    bad: 0,
  };
  out.bad += listed.rejected.length;
  out.quarantined.push(...rejectedAside(sourceKey, listed.rejected));
  for (const { posting, hash } of listed.hashed) {
    let full = posting;
    const extra: RepairCode[] = [];
    if (connector.fetchDetail !== undefined) {
      const due =
        opts.known.get(posting.externalId) !== hash ||
        (opts.sweepBucket !== null && sweepBucketOf(posting.externalId) === opts.sweepBucket);
      if (!due) {
        out.unchanged.push({ sourceKey, externalId: posting.externalId, listingHash: hash });
        continue;
      }
      try {
        full = await connector.fetchDetail(posting, client, opts.signal);
      } catch (err) {
        if (!unreadable(err)) throw err;
        extra.push('detail_unreadable');
      }
      out.details += 1;
    }
    const built = await buildJobRecord(connector, full, board, hash, opts);
    if ('quarantine' in built) {
      out.bad += 1;
      out.quarantined.push({ sourceKey, externalId: posting.externalId, ...built.quarantine });
      continue;
    }
    const repairs = [...extra, ...built.repairs];
    if (repairs.length > 0) out.repaired += 1;
    for (const code of repairs) out.repairs[code] = (out.repairs[code] ?? 0) + 1;
    out.jobs.push(built.record);
  }
  return out;
}
