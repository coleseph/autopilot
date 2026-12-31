/**
 * Discovery repository (T-301): source registry, board claiming for the
 * scheduler, and the minimal job upsert that stores each job with its source's
 * terms flags (AC 3). T-306 adds content hashing and versions to the upsert (dedupe is T-307). Call inside withSystemTx(scope 'discovery'); never do network I/O
 * inside that transaction (claim, fetch outside, then record).
 */
import { TermsFlagsSchema, type CrawlFailReason, type TermsFlags } from '@autopilot/contracts';
import { storedDescription, upsertHashes } from '@autopilot/core';
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import {
  CLEAN_READ_SET,
  failSet,
  GONE_READ_SET,
  READ_OK_SET,
  settleRetirement,
} from './board-retire.js';
import { jsonRows } from './json-rows.js';
import { chunks } from './batch.js';
import { keptRemoteType, listColumns, needsWrite, WHOLE_POSTING } from './job-upsert-columns.js';
import { int4OrNull } from './pay.js';
import { textArray } from './sql-arrays.js';
import type { Tx } from './tx.js';
import { clockAt, holdHost, type PauseReason } from './crawl-hold.js';

export { clockAt, holdHost } from './crawl-hold.js';

export interface JobSourceDef {
  readonly key: string;
  readonly name: string;
  readonly terms: TermsFlags;
  readonly licenceNote: string;
}

export type DueBoard = {
  readonly id: string;
  readonly ats: string;
  readonly slug: string;
  readonly url: string | null;
  readonly etag: string | null;
  /** T-714 §3: validators and cadence state for the next conditional refresh. */
  readonly lastModified: string | null;
  readonly listingHash: string | null;
  readonly refreshIntervalS: number;
  /** T-714 §4: the detail sweep bucket (0-6) due on this refresh, or null. */
  readonly sweepBucket: number | null;
  /** T-714 §3.2 demand floor. Always false until T-713's demand set reaches discovery. */
  readonly hasDemand: boolean;
  /** An open job on the board is counting absences (T-706): the next listing must be complete. */
  readonly closurePending: boolean;
  /** T-950 §D5: the board was paused: this claim is its review. Only a leased claim says. */
  readonly reviewing?: boolean;
};

/** When the board is due next (T-714 §3.2): new interval and jittered delay, seconds. */
export interface BoardCadence {
  readonly intervalS: number;
  readonly dueInS: number;
}

export type BoardCheck =
  | {
      readonly status: 'ok';
      readonly etag: string | null;
      readonly lastModified?: string | null;
      readonly listingHash?: string;
      /** The listing differs from the stored one (stamps last_changed_at). */
      readonly changed?: boolean;
      /** This refresh ran the day's detail sweep bucket. */
      readonly swept?: boolean;
      readonly next?: BoardCadence;
    }
  | {
      readonly status: 'not_modified';
      readonly next?: BoardCadence;
      /** New validators from a 200 whose listing was unchanged. */
      readonly etag?: string;
      readonly lastModified?: string;
    }
  | { readonly status: 'unsupported' }
  /** T-828 D1: why the listing failed, from the closed list; none given counts as `unexpected`. */
  | { readonly status: 'failed'; readonly reason?: CrawlFailReason }
  /** T-829: the hiring system answered 404 or 410 for the board; counts towards retiring it. */
  | { readonly status: 'gone' }
  /**
   * T-950 §D5: a bot check or a robots.txt refusal. The board is not claimed again before its
   * `paused_until` (7 days x 2^pause_count, at most 30 days); `hostWide` also holds the host.
   */
  | {
      readonly status: 'paused';
      readonly reason: PauseReason;
      readonly hostWide: boolean;
    };

/** A posting listed again with the same list entry: only its last-seen time moves (T-714 §4). */
export interface SeenPosting {
  readonly externalId: string;
  readonly listingHash: string;
}

export interface DiscoveredJob {
  readonly externalId: string;
  readonly canonicalUrl: string;
  readonly title: string;
  readonly location?: string | undefined;
  readonly remoteType?: 'onsite' | 'hybrid' | 'remote' | undefined;
  readonly compMin?: number | undefined;
  readonly compMax?: number | undefined;
  readonly compCurrency?: string | undefined;
  readonly descriptionText?: string | undefined;
  readonly postedAt?: Date | undefined;
  readonly termsFlags: TermsFlags;
  /** T-714 §4: hash of the list entry this detail was built from. */
  readonly listingHash?: string | undefined;
}

export const BOARD_REFRESH_SECONDS = 3600;
export const BOARD_BACKOFF_MAX_SECONDS = 7 * 24 * 3600;
/** T-950 §D5: a pause lasts 7 days x 2^pause_count, at most 30 days. */
const PAUSE_BASE_SECONDS = 7 * 24 * 3600;
const PAUSE_MAX_SECONDS = 30 * 24 * 3600;
/** T-714 §4: a board's detail sweep runs at most once a day, one seventh of its postings each. */
export const DETAIL_SWEEP_EVERY_SECONDS = 24 * 3600;
export const DETAIL_SWEEP_BUCKETS = 7;
/** T-714 §3.2 bounds, the same as the column check. */
export const MIN_REFRESH_INTERVAL_SECONDS = 3600;
export const MAX_REFRESH_INTERVAL_SECONDS = 86_400;
/** The longest a recorded due time may be pushed out: 24 h plus 10% jitter. */
const MAX_DUE_IN_SECONDS = Math.round(MAX_REFRESH_INTERVAL_SECONDS * 1.1);

/** Defence in depth for the echoed Last-Modified: printable ASCII, at most 64 chars, else NULL. */
const storableLastModified = (v: string | null | undefined): string | null =>
  v !== null && v !== undefined && v.length <= 64 && /^[\x20-\x7e]+$/.test(v) ? v : null;

const clampInterval = (s: number): number =>
  Math.min(MAX_REFRESH_INTERVAL_SECONDS, Math.max(MIN_REFRESH_INTERVAL_SECONDS, Math.round(s)));
const clampDueIn = (s: number): number => Math.min(MAX_DUE_IN_SECONDS, Math.max(0, Math.round(s)));

/** Upserts the registered sources (terms flags validated) and returns key -> id. */
export async function ensureJobSources(
  tx: Tx,
  defs: readonly JobSourceDef[],
): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const def of defs) {
    const terms = TermsFlagsSchema.parse(def.terms);
    if (terms.source !== def.key) throw new Error(`terms flags of ${def.key} name ${terms.source}`);
    const r = await tx.execute<{ id: string }>(sql`
      INSERT INTO job_sources (key, name, terms_flags, licence_note)
      VALUES (${def.key}, ${def.name}, ${JSON.stringify(terms)}::jsonb, ${def.licenceNote})
      ON CONFLICT (key) DO UPDATE
        SET name = EXCLUDED.name, terms_flags = EXCLUDED.terms_flags,
            licence_note = EXCLUDED.licence_note
      RETURNING id`);
    const id = r.rows[0]?.id;
    if (id !== undefined) ids.set(def.key, id);
  }
  return ids;
}

/**
 * Claims up to `limit` due boards. A board with a recorded due time (T-714 adaptive cadence) is due
 * at that time; one without (never checked, failing, unsupported, or claimed by a worker that
 * crashed) is due after the refresh interval doubled per consecutive failure, capped at a week.
 * Claiming stamps last_checked_at and clears due_at, so concurrent workers skip the board (SKIP
 * LOCKED) and a crashed worker's board comes due again after one interval. It also says whether
 * the day's detail sweep is due, and for which of the seven buckets, and whether a job on the
 * board is waiting for a second complete listing before it closes (T-706).
 *
 * T-950 §D3: a board whose lease has expired without being freed was abandoned by a worker that
 * crashed or stalled, so it is due at once (its next lease number fences the old holder out)
 * instead of after the backoff.
 */
export async function claimDueBoards(tx: Tx, limit: number): Promise<DueBoard[]> {
  return claimBoards(tx, { limit });
}

/** T-950 §D3: the lease a claim stamps on the board (`lease_seq` goes up by one). */
interface ClaimLease {
  readonly worker: string;
  readonly seconds: number;
}

export interface ClaimOptions {
  readonly limit: number;
  /** Stamp a numbered lease on every claimed board. */
  readonly lease?: ClaimLease | undefined;
  /** Only boards of this lane (T-950 §D1). */
  readonly lane?: string | undefined;
  /** The injected clock (T-950 §D3): null or absent reads the database's `now()`. */
  readonly now?: Date | null | undefined;
  /**
   * T-823: boards whose `host_key` is one of these are left alone. A lane passes the hosts that
   * already hold their share of its slots, so one busy host cannot take every slot.
   */
  readonly skipHosts?: readonly string[] | undefined;
  /**
   * T-823: ask whether each claimed board is in demand (`app_crawl_board_demand`, migration 0126),
   * which needs system scope `discovery`. Without it every board reports no demand.
   */
  readonly demand?: boolean | undefined;
}

/**
 * The claim behind `claimDueBoards` and the leased claim (`claimLeasedBoards`, crawl-lease.ts). A
 * board whose lease is still running is never claimed, whether or not this claim leases it.
 */
export async function claimBoards(tx: Tx, opts: ClaimOptions): Promise<DueBoard[]> {
  const at = clockAt(opts.now);
  const leaseSet =
    opts.lease === undefined
      ? sql``
      : sql`, lease_seq = lease_seq + 1, leased_by = ${opts.lease.worker},
            lease_until = ${at} + make_interval(secs => ${opts.lease.seconds})`;
  const lane = opts.lane === undefined ? sql`` : sql`AND crawl_lane = ${opts.lane}`;
  const demand = opts.demand === true ? sql`app_crawl_board_demand(company_boards.id)` : sql`false`;
  const skip = opts.skipHosts ?? [];
  const hosts =
    skip.length === 0
      ? sql``
      : sql`AND (host_key IS NULL OR host_key NOT IN (
              SELECT jsonb_array_elements_text(${JSON.stringify(skip)}::jsonb)))`;
  const leaseOut =
    opts.lease === undefined
      ? sql``
      : sql` lease_seq::text AS "leaseSeq", paused_until IS NOT NULL AS "reviewing",`;
  const r = await tx.execute<DueBoard & { leaseSeq?: string }>(sql`
    UPDATE company_boards SET last_checked_at = ${at}, due_at = NULL${leaseSet}
    WHERE id IN (
      SELECT id FROM company_boards
      WHERE retired_at IS NULL ${lane} ${hosts}
        AND (paused_until IS NULL OR paused_until <= ${at})
        AND NOT EXISTS (SELECT 1 FROM crawl_host_holds h
                        WHERE h.host_key = company_boards.host_key AND h.until > ${at})
        AND (lease_until IS NULL OR lease_until <= ${at})
        AND (lease_until IS NOT NULL OR CASE WHEN due_at IS NOT NULL THEN due_at <= ${at}
                 ELSE last_checked_at IS NULL OR last_checked_at <= ${at} - make_interval(secs =>
                        least(${BOARD_REFRESH_SECONDS} * power(2, least(failure_count, 16)),
                              ${BOARD_BACKOFF_MAX_SECONDS}))
            END)
      ORDER BY coalesce(due_at, last_checked_at) ASC NULLS FIRST, id
      LIMIT ${opts.limit}
      FOR UPDATE SKIP LOCKED)
    RETURNING id, ats, slug, url, etag,
      last_modified AS "lastModified",
      listing_hash AS "listingHash",
      refresh_interval_s AS "refreshIntervalS",
      CASE WHEN detail_refreshed_at IS NULL
             OR detail_refreshed_at <= ${at} - make_interval(secs => ${DETAIL_SWEEP_EVERY_SECONDS})
           THEN detail_sweep_seq % ${DETAIL_SWEEP_BUCKETS} END AS "sweepBucket",
      ${demand} AS "hasDemand",${leaseOut}
      EXISTS (SELECT 1 FROM jobs j WHERE j.board_id = company_boards.id
                AND j.closed_at IS NULL AND j.missing_count >= 1) AS "closurePending"`);
  return r.rows;
}

const dueAt = (next: BoardCadence | undefined, at: ReturnType<typeof clockAt>) =>
  next === undefined ? sql`NULL` : sql`${at} + make_interval(secs => ${clampDueIn(next.dueInS)})`;

/** The lease a fenced write holds (T-950 §D3): the board, the claim's number and its holder. */
export interface BoardLease {
  readonly boardId: string;
  readonly seq: number;
  readonly worker: string;
}

/** Thrown when a write finds the board's lease number or holder changed: nothing was written. */
export class LeaseLost extends Error {
  readonly code = 'lease_lost';
  constructor(readonly lease: BoardLease) {
    super('board lease lost');
    this.name = 'LeaseLost';
  }
}

/**
 * Records a check's outcome. The claim cleared due_at, so a due time present now was asked for by
 * someone else while the check ran; least() keeps the earlier of that and the cadence's own, and
 * a "check now" is never overwritten (least ignores NULL).
 */
export async function recordBoardCheck(tx: Tx, boardId: string, check: BoardCheck): Promise<void> {
  await applyBoardCheck(tx, boardId, check, null, undefined);
}

/** The SET clause of a check's outcome (the `ok` and `not_modified` ones move the cadence). */
function checkSet(check: BoardCheck, at: ReturnType<typeof clockAt>) {
  switch (check.status) {
    case 'ok': {
      const next = check.next;
      return sql`health = 'ok', failure_count = 0, etag = ${check.etag},
          last_modified = ${storableLastModified(check.lastModified)},
          listing_hash = coalesce(${check.listingHash ?? null}, listing_hash),
          last_changed_at = CASE WHEN ${check.changed === true} THEN ${at} ELSE last_changed_at END,
          detail_refreshed_at = CASE WHEN ${check.swept === true} THEN ${at}
                                     ELSE detail_refreshed_at END,
          detail_sweep_seq = CASE WHEN ${check.swept === true} THEN detail_sweep_seq + 1
                                  ELSE detail_sweep_seq END,
          refresh_interval_s = coalesce(${next === undefined ? null : clampInterval(next.intervalS)}::int,
                                        refresh_interval_s),
          due_at = least(due_at, ${dueAt(next, at)}),
          paused_until = NULL, paused_reason = NULL, pause_count = 0, ${CLEAN_READ_SET},
          ${READ_OK_SET(at)}`;
    }
    case 'not_modified': {
      const next = check.next;
      // T-826: the same complete listing again, so its postings were seen now. A board whose last
      // listing was cut short or empty has no mark, and gets none here.
      return sql`health = 'ok', failure_count = 0,
          listed_at = CASE WHEN listed_at IS NOT NULL THEN ${at} END,
          etag = coalesce(${check.etag ?? null}, etag),
          last_modified = coalesce(${storableLastModified(check.lastModified)}, last_modified),
          refresh_interval_s = coalesce(${next === undefined ? null : clampInterval(next.intervalS)}::int,
                                        refresh_interval_s),
          due_at = least(due_at, ${dueAt(next, at)}),
          paused_until = NULL, paused_reason = NULL, pause_count = 0, ${CLEAN_READ_SET},
          ${READ_OK_SET(at)}`;
    }
    // A paused board is due again when its pause ends (the review); its failures are untouched.
    case 'paused': {
      const until = sql`${at} + make_interval(secs => least(${PAUSE_BASE_SECONDS}::float8 *
        power(2, least(pause_count, 6)), ${PAUSE_MAX_SECONDS}::float8))`;
      return sql`paused_until = ${until}, paused_reason = ${check.reason},
          pause_count = pause_count + 1, due_at = ${until}`;
    }
    // A failing board goes back to the backoff rule on last_checked_at (due_at NULL).
    case 'unsupported':
      return sql`health = 'unsupported', failure_count = failure_count + 1, due_at = NULL,
          ${failSet('no_connector', at)}`;
    case 'failed':
      return sql`health = 'failing', failure_count = failure_count + 1, due_at = NULL,
          ${failSet(check.reason ?? 'unexpected', at)}`;
    // T-829: a 404 or 410 read counts towards retiring; the board then waits for the health pass.
    case 'gone':
      return sql`${GONE_READ_SET}, due_at = NULL, ${failSet('board_not_found', at)}`;
  }
}

/**
 * The one UPDATE behind `recordBoardCheck` and the fenced `recordLeasedBoardCheck` (crawl-lease.ts).
 * With a lease the statement also matches the lease number and holder and clears the lease, in the
 * same statement as the outcome (T-950 §D3), and no row matched means `LeaseLost`.
 *
 * T-950 §D5: a pause and a resume each leave a `crawl_board_events` row in the same transaction
 * (only on the leased path, which carries the lease number and the caller's trace id), and a
 * host-wide pause also holds the host. A clean answer from a board that was paused is the resume.
 */
export async function applyBoardCheck(
  tx: Tx,
  boardId: string,
  check: BoardCheck,
  lease: BoardLease | null,
  now: Date | null | undefined,
  trace?: string | null,
): Promise<void> {
  const at = clockAt(now);
  const set = checkSet(check, at);
  const clean = check.status === 'ok' || check.status === 'not_modified';
  if (lease !== null && clean) {
    await tx.execute(sql`INSERT INTO crawl_board_events
        (board_id, kind, reason, pause_count, paused_until, lease_seq, trace_id, created_at)
      SELECT id, 'resumed', paused_reason, pause_count, paused_until, lease_seq,
             ${trace ?? null}, ${at}
        FROM company_boards
        WHERE id = ${boardId} AND paused_until IS NOT NULL
          AND lease_seq = ${lease.seq} AND leased_by = ${lease.worker}`);
  }
  const where =
    lease === null
      ? sql`id = ${boardId}`
      : sql`id = ${boardId} AND lease_seq = ${lease.seq} AND leased_by = ${lease.worker}`;
  const leaseClear = lease === null ? sql`` : sql`, leased_by = NULL, lease_until = NULL`;
  const r = await tx.execute<{ host_key: string | null; paused_until: Date | null }>(
    sql`UPDATE company_boards SET ${set}${leaseClear} WHERE ${where}
        RETURNING host_key, paused_until, pause_count`,
  );
  if (lease !== null && (r.rowCount ?? 0) === 0) throw new LeaseLost(lease);
  if (check.status === 'gone') await settleRetirement(tx, boardId, 'gone');
  if (check.status !== 'paused' || lease === null) return;
  await tx.execute(sql`INSERT INTO crawl_board_events
      (board_id, kind, reason, pause_count, paused_until, lease_seq, trace_id, created_at)
    SELECT id, 'paused', paused_reason, pause_count, paused_until, lease_seq,
           ${trace ?? null}, ${at}
      FROM company_boards WHERE id = ${boardId}`);
  const row = r.rows[0];
  if (check.hostWide && row?.host_key != null && row.paused_until != null) {
    await holdHost(tx, {
      hostKey: row.host_key,
      until: new Date(row.paused_until),
      reason: check.reason,
      setBy: lease.worker,
      now,
    });
  }
}

/** T-714 §4: externalId -> listing hash for the board's jobs that have one, in one query. */
export async function loadListingHashes(tx: Tx, boardId: string): Promise<Map<string, string>> {
  const r = await tx.execute<{ external_id: string; listing_hash: string }>(sql`
    SELECT external_id, listing_hash FROM jobs
    WHERE board_id = ${boardId} AND listing_hash IS NOT NULL AND external_id IS NOT NULL`);
  return new Map(r.rows.map((row) => [row.external_id, row.listing_hash]));
}

/**
 * T-714 §4, T-826: postings that were listed again with an unchanged list entry. On a complete
 * listing the board's own mark says they were seen (last-seen.ts), so only a job that had been
 * closed or was counting absences, or that another board owns, is written: it is open again, as the
 * full upsert would make it.
 * With `touch` (a listing cut short) every one is marked on its own. Only rows whose stored listing
 * hash still matches are touched, so a concurrent change is never hidden. Returns the rows written.
 */
export async function markPostingsSeen(
  tx: Tx,
  input: {
    readonly sourceId: string;
    /** The board that was listed. */
    readonly boardId: string;
    readonly seen: readonly SeenPosting[];
    readonly touch?: boolean | undefined;
  },
): Promise<number> {
  if (input.seen.length === 0) return 0;
  const r = await tx.execute(sql`
    UPDATE jobs j SET last_seen_at = now(), closed_at = NULL, closed_reason = NULL, missing_count = 0,
                      first_missing_at = NULL,
                      content_changed_at = CASE WHEN j.closed_at IS NULL THEN j.content_changed_at ELSE now() END
    FROM unnest(${textArray(input.seen.map((p) => p.externalId))},
                ${textArray(input.seen.map((p) => p.listingHash))}) AS s(external_id, listing_hash)
    WHERE j.source_id = ${input.sourceId} AND j.external_id = s.external_id
      AND j.listing_hash = s.listing_hash
      AND (${input.touch === true} OR j.closed_at IS NOT NULL OR j.missing_count > 0
           OR j.board_id IS DISTINCT FROM ${input.boardId}::uuid)`);
  return r.rowCount ?? 0;
}

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

/** One row per posting for the bulk upsert: a posting listed twice keeps its last entry. */
function discoveredRows(jobs: readonly DiscoveredJob[]) {
  const byId = new Map<string, DiscoveredJob>();
  for (const job of jobs) {
    byId.delete(job.externalId);
    byId.set(job.externalId, job);
  }
  return [...byId.values()].map((job) => {
    const terms = TermsFlagsSchema.parse(job.termsFlags);
    const description = storedDescription(job.descriptionText);
    const hashes = upsertHashes(
      {
        title: job.title,
        locations: job.location === undefined || job.location === '' ? [] : [job.location],
        description,
        comp: { min: job.compMin, max: job.compMax, currency: job.compCurrency },
      },
      sha256Hex,
    );
    return {
      external_id: job.externalId,
      canonical_url: job.canonicalUrl,
      title: job.title,
      location: job.location ?? null,
      remote_type: job.remoteType ?? null,
      // T-822: the bigint columns always carry the pay; the 32-bit ones only a figure that fits.
      pay_min: job.compMin ?? null,
      pay_max: job.compMax ?? null,
      comp_min: int4OrNull(job.compMin),
      comp_max: int4OrNull(job.compMax),
      comp_currency: job.compCurrency ?? null,
      description_text: description,
      posted_at: job.postedAt?.toISOString() ?? null,
      terms_flags: terms,
      normalized_title: hashes.normalizedTitle,
      description_hash: hashes.descriptionHash,
      content_hash: hashes.contentHash,
      listing_hash: job.listingHash ?? null,
    };
  });
}

/**
 * Inserts or refreshes jobs seen on a board. Every row gets the source's terms flags (T-301) and a
 * content hash (T-306): when the hash changes the job's version goes up and it is queued for
 * enrichment again, so a re-run never costs a model call. A reopened (previously skipped) job is
 * queued again too.
 *
 * T-826: a posting that is stored as listed is not written, nor locked: it is left out before the
 * insert, because an `ON CONFLICT ... WHERE` that is false still locks the row, and a lock is a
 * write too.
 *
 * T-714 §5: one `INSERT … SELECT FROM jsonb_to_recordset` per 500 jobs, never a statement per row.
 * A posting listed twice keeps its last entry (one row may not be upserted twice in a statement).
 */
export async function upsertDiscoveredJobs(
  tx: Tx,
  input: {
    readonly sourceId: string;
    readonly boardId: string;
    readonly jobs: readonly DiscoveredJob[];
    /**
     * T-821: set when the records come from the list entry of a connector with a detail call: the
     * columns its detail owns. A posting already stored then keeps them (list mode).
     */
    readonly detailAdds?: readonly ('pay' | 'text' | 'form')[] | undefined;
    /** The listing was cut short: each posting on it keeps its own last-seen mark (last-seen.ts). */
    readonly touch?: boolean | undefined;
  },
): Promise<number> {
  const rows = discoveredRows(input.jobs);
  for (const chunk of chunks(rows)) {
    await tx.execute(sql`
      INSERT INTO jobs (source_id, board_id, company_id, external_id, canonical_url, title,
                        location, remote_type, comp_min, comp_max, pay_min, pay_max,
                        comp_currency, description_text, posted_at, first_seen_at, last_seen_at, terms_flags,
                        normalized_title, description_hash, content_hash, version, enrich_status,
                        listing_hash, content_changed_at)
      SELECT ${input.sourceId}::uuid, ${input.boardId}::uuid,
             (SELECT company_id FROM company_boards WHERE id = ${input.boardId}),
             r.external_id, r.canonical_url, r.title, r.location, r.remote_type, r.comp_min,
             r.comp_max, r.pay_min, r.pay_max, r.comp_currency, r.description_text, r.posted_at, now(), now(),
             r.terms_flags, r.normalized_title, r.description_hash, r.content_hash, 1, 'pending',
             r.listing_hash, now()
        FROM jsonb_to_recordset(${jsonRows(chunk)}::jsonb) AS r(
               external_id text, canonical_url text, title text, location text, remote_type text,
               comp_min integer, comp_max integer, pay_min bigint, pay_max bigint,
               comp_currency text, description_text text,
               posted_at timestamptz, terms_flags jsonb, normalized_title text,
               description_hash text, content_hash text, listing_hash text)
        LEFT JOIN jobs j ON j.source_id = ${input.sourceId}::uuid AND j.external_id = r.external_id
       WHERE j.id IS NULL OR ${input.touch === true} OR ${needsWrite(input.boardId, input.detailAdds === undefined)}
      ON CONFLICT (source_id, external_id) DO UPDATE SET
        canonical_url = EXCLUDED.canonical_url, title = EXCLUDED.title,
        location = EXCLUDED.location, remote_type = ${keptRemoteType(input.detailAdds)},
        posted_at = EXCLUDED.posted_at, last_seen_at = now(), closed_at = NULL, closed_reason = NULL,
        missing_count = 0, first_missing_at = NULL,
        terms_flags = EXCLUDED.terms_flags,
        normalized_title = EXCLUDED.normalized_title,
        listing_hash = EXCLUDED.listing_hash,
        ${input.detailAdds === undefined ? WHOLE_POSTING : listColumns(input.detailAdds)}`);
  }
  return rows.length;
}
