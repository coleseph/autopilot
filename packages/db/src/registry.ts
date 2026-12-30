/**
 * Company and board registry persistence (T-304). Call inside withSystemTx(scope 'discovery');
 * no network I/O inside that transaction. Boards are global rows; user-added companies record
 * `added_by_user_id` for the per-user quota.
 */
import { notifyCrawlDue } from './crawl-lanes.js';
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';
import {
  BOARD_BACKOFF_MAX_SECONDS,
  BOARD_REFRESH_SECONDS,
  LeaseLost,
  type BoardLease,
} from './discovery.js';

export interface BoardUpsert {
  readonly company: string;
  readonly normalizedName: string;
  readonly domain?: string | undefined;
  readonly ats: string;
  readonly slug: string;
  readonly url?: string | undefined;
  readonly discoveredVia: string;
  readonly addedByUserId?: string | undefined;
}

export type ProbeOutcome =
  | { readonly kind: 'ok'; readonly etag?: string | undefined }
  | { readonly kind: 'not_modified' }
  | { readonly kind: 'gone' }
  | { readonly kind: 'error' };

/** A board that 404s this many probes in a row is retired; transient errors need far more. */
export const RETIRE_AFTER_GONE = 3;
export const RETIRE_AFTER_ERRORS = 20;

/** Inserts missing boards (and their companies); existing (ats, slug) pairs are left untouched. */
export async function upsertBoards(
  tx: Tx,
  inputs: readonly BoardUpsert[],
): Promise<{ created: number; existing: number }> {
  if (inputs.length === 0) return { created: 0, existing: 0 };
  const known = await tx.execute<{ ats: string; slug: string }>(sql`
    SELECT b.ats, b.slug FROM company_boards b
    JOIN jsonb_to_recordset(${JSON.stringify(inputs.map((i) => ({ ats: i.ats, slug: i.slug })))}::jsonb)
      AS t(ats text, slug text) ON t.ats = b.ats AND t.slug = b.slug`);
  const have = new Set(known.rows.map((r) => `${r.ats}/${r.slug}`));
  const fresh = inputs.filter((i, n) => {
    const key = `${i.ats}/${i.slug}`;
    return !have.has(key) && inputs.findIndex((o) => `${o.ats}/${o.slug}` === key) === n;
  });
  if (fresh.length === 0) return { created: 0, existing: inputs.length };

  const names = [...new Set(fresh.map((i) => i.normalizedName))];
  const found = await tx.execute<{ id: string; normalized_name: string }>(sql`
    SELECT DISTINCT ON (normalized_name) id, normalized_name FROM companies
    WHERE normalized_name IN (SELECT jsonb_array_elements_text(${JSON.stringify(names)}::jsonb))
    ORDER BY normalized_name, created_at`);
  const companyIds = new Map(found.rows.map((r) => [r.normalized_name, r.id]));
  const missing = names.filter((n) => !companyIds.has(n));
  for (const name of missing) {
    const first = fresh.find((i) => i.normalizedName === name);
    if (!first) continue;
    const r = await tx.execute<{ id: string }>(sql`
      INSERT INTO companies (name, normalized_name, domain, added_by_user_id)
      VALUES (${first.company}, ${name}, ${first.domain ?? null}, ${first.addedByUserId ?? null})
      RETURNING id`);
    const id = r.rows[0]?.id;
    if (id !== undefined) companyIds.set(name, id);
  }
  const rows = fresh.map((i) => ({ ...i, companyId: companyIds.get(i.normalizedName) ?? null }));
  const inserted = await tx.execute(sql`
    INSERT INTO company_boards (company_id, ats, slug, url, health, discovered_via)
    SELECT t.company_id, t.ats, t.slug, t.url, 'unknown', t.via
    FROM jsonb_to_recordset(${JSON.stringify(
      rows.map((r) => ({
        company_id: r.companyId,
        ats: r.ats,
        slug: r.slug,
        url: r.url ?? null,
        via: r.discoveredVia,
      })),
    )}::jsonb) AS t(company_id uuid, ats text, slug text, url text, via text)
    ON CONFLICT (ats, slug) DO NOTHING`);
  const created = inserted.rowCount ?? 0;
  // A new board is due at once: wake the crawl's lane loops instead of waiting for their poll.
  if (created > 0) await notifyCrawlDue(tx);
  return { created, existing: inputs.length - created };
}

/**
 * Board rows for source feeds (T-951): a reader of an aggregator has no company, so the row has
 * none. Existing (ats, slug) pairs are left untouched, so calling this every tick adds nothing.
 */
export async function ensureFeedBoards(
  tx: Tx,
  feeds: readonly { readonly ats: string; readonly slug: string }[],
  off: readonly string[] = [],
): Promise<number> {
  // A reader whose flag is off keeps its row but is retired, so it is neither claimed nor counted
  // in the lane backlog; turning the flag back on revives it.
  if (off.length > 0)
    await tx.execute(sql`
      UPDATE company_boards SET retired_at = now()
      WHERE discovered_via = 'feed' AND retired_at IS NULL AND ats IN (SELECT jsonb_array_elements_text(${JSON.stringify(off)}::jsonb))`);
  if (feeds.length === 0) return 0;
  await tx.execute(sql`
    UPDATE company_boards SET retired_at = NULL
    WHERE discovered_via = 'feed' AND retired_at IS NOT NULL
      AND ats IN (SELECT jsonb_array_elements_text(${JSON.stringify(feeds.map((f) => f.ats))}::jsonb))`);
  const r = await tx.execute(sql`
    INSERT INTO company_boards (ats, slug, health, discovered_via)
    SELECT t.ats, t.slug, 'unknown', 'feed'
    FROM jsonb_to_recordset(${JSON.stringify(feeds)}::jsonb) AS t(ats text, slug text)
    ON CONFLICT (ats, slug) DO NOTHING`);
  return r.rowCount ?? 0;
}

/** Companies a user added (their quota counts these). */
export async function countCompaniesAddedBy(tx: Tx, userId: string): Promise<number> {
  const r = await tx.execute<{ n: string }>(
    sql`SELECT count(*)::text AS n FROM companies WHERE added_by_user_id = ${userId}`,
  );
  return Number(r.rows[0]?.n ?? 0);
}

/**
 * Records a health probe and retires boards that stay gone (404/410) or keep failing. With a
 * `lease` (the health pass's claim, T-950 §D3) the UPDATE also matches the lease number and holder
 * and frees the lease in the same statement, and a board another worker took over throws
 * `LeaseLost` with nothing written.
 */
export async function recordHealthProbe(
  tx: Tx,
  boardId: string,
  outcome: ProbeOutcome,
  lease?: BoardLease,
): Promise<void> {
  const set = healthSet(outcome);
  const where =
    lease === undefined
      ? sql`id = ${boardId}`
      : sql`id = ${boardId} AND lease_seq = ${lease.seq} AND leased_by = ${lease.worker}`;
  const free = lease === undefined ? sql`` : sql`, leased_by = NULL, lease_until = NULL`;
  const r = await tx.execute(sql`UPDATE company_boards SET ${set}${free} WHERE ${where}`);
  if (lease !== undefined && (r.rowCount ?? 0) === 0) throw new LeaseLost(lease);
}

function healthSet(outcome: ProbeOutcome) {
  switch (outcome.kind) {
    case 'ok':
      return sql`health = 'ok', failure_count = 0, last_checked_at = now(),
        etag = coalesce(${outcome.etag ?? null}, etag), retired_at = NULL`;
    case 'not_modified':
      return sql`health = 'ok', failure_count = 0, last_checked_at = now(), retired_at = NULL`;
    case 'gone':
      return sql`health = 'gone', failure_count = failure_count + 1, last_checked_at = now(),
        retired_at = CASE WHEN failure_count + 1 >= ${RETIRE_AFTER_GONE}
                          THEN coalesce(retired_at, now()) ELSE retired_at END`;
    case 'error':
      return sql`health = 'degraded', failure_count = failure_count + 1, last_checked_at = now(),
        retired_at = CASE WHEN failure_count + 1 >= ${RETIRE_AFTER_ERRORS}
                          THEN coalesce(retired_at, now()) ELSE retired_at END`;
  }
}

type HealthProbeBoard = {
  readonly id: string;
  readonly ats: string;
  readonly slug: string;
  readonly etag: string | null;
  /** T-950 §D3: the lease this claim took; present when the claim leased. */
  readonly lease?: BoardLease;
};

/**
 * Claims up to `limit` boards for the health pass: live boards with no scheduled listing (never
 * checked, failing or unsupported) whose backoff on last_checked_at has passed. A board with a
 * due time belongs to discovery, whose own listing records its health, so the pass never takes
 * it: claiming it would clear the due time and push its next listing (and any "check now" or
 * pending closure, T-706) back by a refresh interval. Stamping last_checked_at is the claim, as
 * in claimDueBoards, so concurrent passes skip the board. A board whose lease is running belongs
 * to a crawl worker (T-950) and is skipped too, and so is a paused one (§D5).
 *
 * With `lease` every claimed board is leased to the worker, and `recordHealthProbe` writes its
 * result fenced on that lease: a pass that stalled past its lease cannot overwrite what the next
 * holder recorded.
 */
export async function claimBoardsForHealthProbe(
  tx: Tx,
  limit: number,
  lease?: { readonly worker: string; readonly seconds: number },
): Promise<HealthProbeBoard[]> {
  const set =
    lease === undefined
      ? sql``
      : sql`, lease_seq = lease_seq + 1, leased_by = ${lease.worker},
            lease_until = now() + make_interval(secs => ${lease.seconds})`;
  const seq = lease === undefined ? sql`` : sql`, lease_seq::text AS "leaseSeq"`;
  const r = await tx.execute<HealthProbeBoard & { leaseSeq?: string }>(sql`
    UPDATE company_boards SET last_checked_at = now()${set}
    WHERE id IN (
      SELECT id FROM company_boards
      WHERE retired_at IS NULL AND due_at IS NULL
        AND discovered_via IS DISTINCT FROM 'feed'
        AND (lease_until IS NULL OR lease_until <= now())
        AND (paused_until IS NULL OR paused_until <= now())
        AND (last_checked_at IS NULL OR last_checked_at <= now() - make_interval(secs =>
               least(${BOARD_REFRESH_SECONDS} * power(2, least(failure_count, 16)),
                     ${BOARD_BACKOFF_MAX_SECONDS})))
      ORDER BY last_checked_at ASC NULLS FIRST
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED)
    RETURNING id, ats, slug, etag${seq}`);
  return r.rows.map(({ leaseSeq, ...board }) =>
    lease === undefined || leaseSeq === undefined
      ? board
      : { ...board, lease: { boardId: board.id, seq: Number(leaseSeq), worker: lease.worker } },
  );
}

/** Health histogram over live boards, for the registry dashboard and the seeding check. */
export async function boardHealthCounts(tx: Tx): Promise<Record<string, number>> {
  const r = await tx.execute<{ health: string | null; n: string }>(sql`
    SELECT coalesce(health, 'unknown') AS health, count(*)::text AS n
    FROM company_boards WHERE retired_at IS NULL GROUP BY 1`);
  return Object.fromEntries(r.rows.map((x) => [x.health ?? 'unknown', Number(x.n)]));
}
