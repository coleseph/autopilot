/**
 * The one write of a detail batch (T-821 D6, docs/design/T-821.md). See crawl-detail.ts for the
 * queue and its fences. Call inside withSystemTx(scope 'discovery').
 */
import { storedDescription, upsertHashes } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { DetailLease } from './crawl-detail-claim.js';
import { DETAIL_GIVE_UP_AFTER, dropUnreadDetails } from './crawl-detail.js';
import { clockAt } from './discovery.js';
import { recordFormSchema } from './fill-session.js';
import { refreshRolesOfJobs } from './role-refresh.js';
import { int4OrNull } from './pay.js';
import { uuidArray } from './sql-arrays.js';
import type { Tx } from './tx.js';

const BACKOFF_MAX_SECONDS = 6 * 3600;
/** The columns a detail may add to a stored job (D2). The form is passed apart. */
export interface DetailColumns {
  /** Present when the connector's detail adds pay: the detail's pay, or none. */
  readonly pay?: {
    readonly min?: number | undefined;
    readonly max?: number | undefined;
    readonly currency?: string | undefined;
  };
  /** Present when the connector's detail adds the text. */
  readonly text?: { readonly description: string | undefined };
}

export type DetailResult =
  | {
      readonly jobId: string;
      readonly kind: 'read';
      readonly columns: DetailColumns;
      /** The form converted by the ATS adapter, when the detail carried one. */
      readonly form?: {
        readonly ats: string;
        readonly signature: string;
        readonly schema: unknown;
      };
    }
  /**
   * The answer arrived but cannot be read (T-822's test), or its form cannot be converted. The
   * columns it could still state (its pay) are written when the row is given up.
   */
  | { readonly jobId: string; readonly kind: 'unreadable'; readonly columns?: DetailColumns }
  /** A 404 or 410: the posting closed between the list and the detail. */
  | { readonly jobId: string; readonly kind: 'gone' }
  /** Not read (the call failed in transit, the budget deferred, or the batch stopped early). */
  | {
      readonly jobId: string;
      readonly kind: 'release';
      /** When to try again; absent releases the row as it was. */
      readonly retryAt?: Date;
      /** A failure in transit backs off, doubling from a minute; a deferral does not. */
      readonly failed?: boolean;
    };

export interface DetailCommitSummary {
  readonly read: number;
  /** Rows whose lease number was gone (the listing changed, or another worker took them). */
  readonly superseded: number;
  readonly unreadable: number;
  readonly gaveUp: number;
  readonly gone: number;
  readonly released: number;
  /** The board was paused or retired: the whole batch was released and nothing written. */
  readonly boardBlocked: boolean;
}

interface JobRow extends Record<string, unknown> {
  id: string;
  title: string;
  location: string | null;
  description_text: string | null;
  pay_min: string | null;
  pay_max: string | null;
  comp_currency: string | null;
  comp_source: string | null;
  content_hash: string | null;
  listing_hash: string | null;
  open: boolean;
}

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');
const noPay = (p: NonNullable<DetailColumns['pay']>): boolean =>
  p.min === undefined && p.max === undefined;
const num = (v: string | null): number | undefined => (v === null ? undefined : Number(v));

/**
 * Writes the detail's columns on one open job and brings `content_hash` in line with what is then
 * stored (D6 step 4): a changed hash bumps the version, clears the fingerprint and queues
 * enrichment, exactly as the listing upsert does. With no columns it only settles the hash, which
 * is what a row reaching a final state needs (D6 step 7). UPDATE only.
 */
async function settleJob(tx: Tx, job: JobRow, columns: DetailColumns): Promise<void> {
  // Pay that enrichment read out of the text sits in the same columns. The posting did not state
  // it, so it is no part of the content hash, and a detail without pay leaves it where it is.
  // Pay the detail states takes the mark over (`ats`), so the next enrichment gets it as stated.
  const fromText = job.comp_source === 'text';
  const stated = columns.pay !== undefined && !noPay(columns.pay) ? columns.pay : undefined;
  const keepPay = fromText && stated === undefined;
  const pay =
    stated ??
    (columns.pay !== undefined || fromText
      ? {}
      : { min: num(job.pay_min), max: num(job.pay_max), currency: job.comp_currency ?? undefined });
  const payColumns = keepPay
    ? sql``
    : sql`pay_min = ${pay.min ?? null}, pay_max = ${pay.max ?? null},
      comp_min = ${int4OrNull(pay.min)}, comp_max = ${int4OrNull(pay.max)},
      comp_currency = ${pay.currency ?? null},
      comp_source = ${columns.pay === undefined ? sql`comp_source` : stated === undefined ? null : 'ats'},`;
  const description =
    columns.text === undefined
      ? (job.description_text ?? undefined)
      : (storedDescription(columns.text.description) ?? undefined);
  const hashes = upsertHashes(
    {
      title: job.title,
      locations: job.location === null || job.location === '' ? [] : [job.location],
      description,
      comp: { min: pay.min, max: pay.max, currency: pay.currency },
    },
    sha256Hex,
  );
  await tx.execute(sql`
    UPDATE jobs SET
      ${payColumns}
      description_text = ${description ?? null},
      normalized_title = ${hashes.normalizedTitle},
      description_hash = ${hashes.descriptionHash},
      content_changed_at = CASE WHEN content_hash IS DISTINCT FROM ${hashes.contentHash}
                                THEN now() ELSE content_changed_at END,
      dedupe_fingerprint = CASE WHEN content_hash IS DISTINCT FROM ${hashes.contentHash}
                                THEN NULL ELSE dedupe_fingerprint END,
      version = CASE WHEN content_hash IS DISTINCT FROM ${hashes.contentHash}
                     THEN coalesce(version, 0) + 1 ELSE coalesce(version, 1) END,
      enrich_status = CASE WHEN content_hash IS DISTINCT FROM ${hashes.contentHash}
                             OR enrich_status = 'skipped' THEN 'pending' ELSE enrich_status END,
      enrich_attempts = CASE WHEN content_hash IS DISTINCT FROM ${hashes.contentHash}
                               OR enrich_status = 'skipped' THEN 0 ELSE enrich_attempts END,
      content_hash = ${hashes.contentHash}
    WHERE id = ${job.id} AND closed_at IS NULL`);
}

const EMPTY: DetailCommitSummary = {
  read: 0,
  superseded: 0,
  unreadable: 0,
  gaveUp: 0,
  gone: 0,
  released: 0,
  boardBlocked: false,
};

interface HeldRow extends Record<string, unknown> {
  job_id: string;
  listing_hash: string;
  unreadable_count: number;
}

/** Board `FOR SHARE`, jobs `FOR UPDATE` by id, then the batch's own queue rows by id (D6 steps 1-3). */
async function lockBatch(tx: Tx, lease: DetailLease, ids: readonly string[]) {
  const board = await tx.execute<{ blocked: boolean }>(sql`
    SELECT (retired_at IS NOT NULL OR paused_until IS NOT NULL) AS blocked
      FROM company_boards WHERE id = ${lease.boardId} FOR SHARE`);
  const jobs = await tx.execute<JobRow>(sql`
    SELECT id, title, location, description_text, pay_min::text AS pay_min,
           pay_max::text AS pay_max, comp_currency, comp_source, content_hash, listing_hash,
           (closed_at IS NULL) AS open
      FROM jobs WHERE id = ANY(${uuidArray(ids)}) ORDER BY id FOR UPDATE`);
  const held = await tx.execute<HeldRow>(sql`
    SELECT job_id, listing_hash, unreadable_count FROM posting_detail_queue
     WHERE job_id = ANY(${uuidArray(ids)}) AND board_id = ${lease.boardId}
       AND lease_seq = ${lease.seq} AND leased_by = ${lease.worker}
     ORDER BY job_id FOR UPDATE`);
  return {
    blocked: board.rows[0]?.blocked !== false,
    jobOf: new Map(jobs.rows.map((j) => [j.id, j])),
    rowOf: new Map(held.rows.map((r) => [r.job_id, r])),
  };
}

type Counts = { -readonly [K in keyof DetailCommitSummary]: DetailCommitSummary[K] };

/** One posting of the batch whose row is still ours and whose job is open on the same listing. */
async function applyResult(
  tx: Tx,
  at: ReturnType<typeof clockAt>,
  out: Counts,
  item: { result: Exclude<DetailResult, { kind: 'release' }>; row: HeldRow; job: JobRow },
): Promise<boolean> {
  const { result, row, job } = item;
  if (result.kind === 'read') {
    await settleJob(tx, job, result.columns);
    if (result.form !== undefined)
      await recordFormSchema(tx, { jobId: job.id, source: 'api', ...result.form });
    out.read += 1;
    return true;
  }
  if (result.kind === 'gone' || row.unreadable_count + 1 >= DETAIL_GIVE_UP_AFTER) {
    const state = result.kind === 'gone' ? 'gone' : 'given_up';
    await endRow(tx, row.job_id, state);
    await settleJob(tx, job, result.kind === 'unreadable' ? (result.columns ?? {}) : {});
    if (state === 'gone') out.gone += 1;
    else out.gaveUp += 1;
    return false;
  }
  out.unreadable += 1;
  await tx.execute(sql`UPDATE posting_detail_queue
    SET unreadable_count = unreadable_count + 1, leased_by = NULL, lease_until = NULL,
        claim_at = ${at} + make_interval(hours => (2 ^ (unreadable_count + 1))::int)
    WHERE job_id = ${row.job_id}`);
  return false;
}

/**
 * The one write of a detail batch (D6): the locks of `lockBatch`, then each posting whose queue row
 * still carries this lease. A row that does not match was cancelled by a newer listing or taken
 * over, and nothing is written for it.
 */
export async function commitDetailBatch(
  tx: Tx,
  lease: DetailLease,
  results: readonly DetailResult[],
  now?: Date | null,
  traceId = 'detail-commit',
): Promise<DetailCommitSummary> {
  if (results.length === 0) return EMPTY;
  const at = clockAt(now);
  const ids = [...new Set(results.map((r) => r.jobId))].sort();
  const { blocked, jobOf, rowOf } = await lockBatch(tx, lease, ids);
  if (blocked) {
    await freeRows(tx, [...rowOf.keys()], at, null);
    return { ...EMPTY, released: rowOf.size, boardBlocked: true };
  }
  const out: Counts = { ...EMPTY, superseded: ids.length - rowOf.size };
  const done: string[] = [];
  const unread: string[] = [];
  for (const result of results) {
    const row = rowOf.get(result.jobId);
    if (row === undefined) continue;
    if (result.kind === 'release') {
      out.released += 1;
      await freeRows(tx, [row.job_id], at, result.retryAt ?? null, result.failed === true);
      continue;
    }
    const job = jobOf.get(result.jobId);
    // The listing moved on, or the job closed, while the detail was read: write nothing, and
    // let the next listing queue the posting again.
    if (job === undefined || !job.open || job.listing_hash !== row.listing_hash) {
      out.superseded += 1;
      unread.push(row.job_id);
    } else if (await applyResult(tx, at, out, { result, row, job })) {
      done.push(row.job_id);
    }
  }
  if (done.length > 0)
    await tx.execute(sql`DELETE FROM posting_detail_queue WHERE job_id = ANY(${uuidArray(done)})`);
  await dropUnreadDetails(tx, unread);
  // T-961 D4: in the same transaction, so search shows what the detail changed (its pay, its text).
  const changed = await tx.execute<{ id: string }>(sql`
    SELECT id FROM jobs WHERE id = ANY(${uuidArray(ids)}) AND content_changed_at = now()`);
  await refreshRolesOfJobs(tx, {
    jobIds: changed.rows.map((r) => r.id),
    reason: 'crawl',
    traceId,
  });
  return out;
}

/** A final state: the row stays, unleased, until a later listing queues the posting again. */
async function endRow(tx: Tx, jobId: string, state: 'given_up' | 'gone'): Promise<void> {
  await tx.execute(sql`UPDATE posting_detail_queue
    SET state = ${state}, leased_by = NULL, lease_until = NULL,
        unreadable_count = CASE WHEN ${state} = 'given_up'
                                THEN ${DETAIL_GIVE_UP_AFTER} ELSE unreadable_count END
    WHERE job_id = ${jobId}`);
}

/**
 * Gives rows back. With `retryAt` they come due then (a budget deferral: nothing failed). With
 * `backoff` the call failed in transit: the row waits a minute, doubling per failure in a row, up
 * to six hours, and is never given up for it.
 */
async function freeRows(
  tx: Tx,
  jobIds: readonly string[],
  at: ReturnType<typeof clockAt>,
  retryAt: Date | null,
  backoff = false,
): Promise<void> {
  if (jobIds.length === 0) return;
  const due =
    retryAt !== null
      ? sql`, claim_at = greatest(claim_at, ${retryAt.toISOString()}::timestamptz)`
      : backoff
        ? sql`, transit_failures = least(transit_failures + 1, 20),
              claim_at = ${at} + make_interval(secs =>
                least(${BACKOFF_MAX_SECONDS}, 60 * (2 ^ least(transit_failures, 10)))::int)`
        : sql``;
  await tx.execute(sql`UPDATE posting_detail_queue
    SET leased_by = NULL, lease_until = NULL${due}
    WHERE job_id = ANY(${uuidArray(jobIds)})`);
}
