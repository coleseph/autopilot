/**
 * Adaptive board cadence and change detection (T-714 §3, §4). Pure functions only: the scheduler
 * calls them, the board store persists what they return.
 *
 * - A board whose listing changed is checked twice as often (never more than hourly); an unchanged
 *   one 1.5 times less often (never less than daily). A board with an open job someone wants is
 *   checked at least every 6 h.
 * - A listing's hash covers every posting's id and list entry, so a 200 with the same listing is
 *   "unchanged" even where the ATS sends no ETag (Workable, SmartRecruiters).
 * - Detail is fetched only for new or changed postings. A daily sweep refetches one seventh of a
 *   board's postings (by a hash of the job id), so every posting is refetched about once a week
 *   without a burst on any one refresh.
 */
import { createHash } from 'node:crypto';
import type { RawPosting } from './connector.js';

export const MIN_INTERVAL_S = 3_600;
export const MAX_INTERVAL_S = 86_400;
export const DEMAND_MAX_INTERVAL_S = 6 * 3_600;
/** ±10% jitter on the next due time, so boards that start together drift apart. */
export const DUE_JITTER = 0.1;
/** Sweep buckets: a posting is refetched on the sweep whose bucket matches its id's. */
export const SWEEP_BUCKETS = 7;

export type ListingChange = 'changed' | 'unchanged';

/** The next refresh interval in whole seconds, always within [1 h, 24 h] (6 h with demand). */
export function nextInterval(
  currentS: number,
  change: ListingChange,
  opts: { readonly hasDemand?: boolean } = {},
): number {
  const current = Number.isFinite(currentS)
    ? Math.min(MAX_INTERVAL_S, Math.max(MIN_INTERVAL_S, currentS))
    : MIN_INTERVAL_S;
  const next = change === 'changed' ? current / 2 : current * 1.5;
  const cap = opts.hasDemand === true ? DEMAND_MAX_INTERVAL_S : MAX_INTERVAL_S;
  return Math.round(Math.min(cap, Math.max(MIN_INTERVAL_S, next)));
}

/** Seconds until the board is due: the interval ±10%. `random` returns [0, 1). */
export function dueInSeconds(intervalS: number, random: () => number = Math.random): number {
  const r = Math.min(1, Math.max(0, random()));
  return Math.round(intervalS * (1 - DUE_JITTER + 2 * DUE_JITTER * r));
}

/** JSON with sorted object keys, so equal payloads hash equally whatever their key order. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  }
  // Payloads come from JSON.parse, so the rest are JSON scalars; undefined has no JSON form.
  return value === undefined ? 'null' : JSON.stringify(value);
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Hash of one list entry: its id and everything the list said about it. */
export function postingHash(posting: RawPosting): string {
  return sha256(`${posting.externalId}\n${stableJson(posting.payload)}`);
}

/** Hash of a list entry that could not be read (T-822), as it was served. */
export function entryHash(raw: unknown): string {
  return sha256(stableJson(raw));
}

/** Hash of a whole listing: the sorted (id, entry hash) pairs. Order on the page does not matter. */
export function listingHash(entries: readonly { externalId: string; hash: string }[]): string {
  const lines = entries.map((e) => `${e.externalId}\t${e.hash}`).sort();
  return sha256(lines.join('\n'));
}

/** The sweep bucket of a posting, 0 to 6. */
export function sweepBucketOf(externalId: string): number {
  const first = createHash('sha256').update(externalId).digest()[0] ?? 0;
  return first % SWEEP_BUCKETS;
}
