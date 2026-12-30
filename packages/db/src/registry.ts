/**
 * Company and board registry persistence (T-304). Call inside withSystemTx(scope 'discovery');
 * no network I/O inside that transaction. Boards are global rows. A board a user adds gets a company
 * of its own and counts as unconfirmed (`confirmed_via` null, T-894) until an import or staff say
 * otherwise; `user_boards` records who added it.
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
}

export type ProbeOutcome =
  | { readonly kind: 'ok'; readonly etag?: string | undefined }
  | { readonly kind: 'not_modified' }
  | { readonly kind: 'gone' }
  | { readonly kind: 'error' };

/** A board that 404s this many probes in a row is retired; transient errors need far more. */
export const RETIRE_AFTER_GONE = 3;
export const RETIRE_AFTER_ERRORS = 20;

const SAME_DOMAIN = (domain: string | undefined): string | null =>
  domain === undefined || domain === '' ? null : domain.toLowerCase();

type KnownBoard = {
  readonly id: string;
  readonly ats: string;
  readonly slug: string;
  readonly company_id: string | null;
  readonly confirmed_via: string | null;
  readonly confirm_blocked_at: string | null;
};

async function knownBoards(tx: Tx, inputs: readonly BoardUpsert[]): Promise<KnownBoard[]> {
  const r = await tx.execute<KnownBoard>(sql`
    SELECT b.id, b.ats, b.slug, b.company_id, b.confirmed_via, b.confirm_blocked_at
    FROM company_boards b
    JOIN jsonb_to_recordset(${JSON.stringify(inputs.map((i) => ({ ats: i.ats, slug: i.slug })))}::jsonb)
      AS t(ats text, slug text) ON t.ats = b.ats AND t.slug = b.slug`);
  return r.rows;
}

/** Existing companies by domain. A name alone never matches (T-894 D2). */
async function companiesByDomain(tx: Tx, domains: readonly string[]): Promise<Map<string, string>> {
  if (domains.length === 0) return new Map();
  const found = await tx.execute<{ id: string; domain: string }>(sql`
    SELECT DISTINCT ON (lower(domain)) id, lower(domain) AS domain FROM companies
    WHERE lower(domain) IN (SELECT jsonb_array_elements_text(${JSON.stringify(domains)}::jsonb))
    ORDER BY lower(domain), created_at`);
  return new Map(found.rows.map((r) => [r.domain, r.id]));
}

const boardKey = (i: { ats: string; slug: string }): string => `${i.ats}/${i.slug}`;

/**
 * The company each new board of an import gets (T-894 D2): the existing one with the same domain,
 * else a new one. Boards of one batch share a company only through the same domain; a board with no
 * domain gets a company of its own, whatever its name.
 */
async function importCompanies(
  tx: Tx,
  fresh: readonly BoardUpsert[],
): Promise<Map<string, string>> {
  const domains = [...new Set(fresh.flatMap((i) => SAME_DOMAIN(i.domain) ?? []))];
  const byDomain = await companiesByDomain(tx, domains);
  const ids = new Map<string, string>();
  for (const i of fresh) {
    const domain = SAME_DOMAIN(i.domain);
    const shared = domain === null ? undefined : byDomain.get(domain);
    if (shared !== undefined) {
      ids.set(boardKey(i), shared);
      continue;
    }
    const r = await tx.execute<{ id: string }>(sql`
      INSERT INTO companies (name, normalized_name, domain)
      VALUES (${i.company}, ${i.normalizedName}, ${domain}) RETURNING id`);
    const id = r.rows[0]?.id;
    if (id === undefined) continue;
    ids.set(boardKey(i), id);
    if (domain !== null) byDomain.set(domain, id);
  }
  return ids;
}

/**
 * The import lists a board that a user added first: it joins the company with the import's domain
 * if there is one, and otherwise keeps its own company, which takes the import's name and domain
 * (D2). No company is made for it.
 */
async function confirmByImport(
  tx: Tx,
  board: KnownBoard,
  input: BoardUpsert,
  byDomain: ReadonlyMap<string, string>,
): Promise<void> {
  const domain = SAME_DOMAIN(input.domain);
  const attach = domain === null ? undefined : byDomain.get(domain);
  const own = board.company_id;
  if (attach === undefined && own !== null) {
    await tx.execute(sql`
      UPDATE companies SET name = ${input.company}, normalized_name = ${input.normalizedName},
        domain = coalesce(domain, ${domain}) WHERE id = ${own}`);
  }
  await setBoardConfirmation(tx, board.id, 'import', attach ?? own);
}

/**
 * Inserts missing boards (and their companies, T-894 D2). Existing (ats, slug) pairs are left
 * untouched, except that a directory import confirms a board nobody had confirmed yet and that
 * staff have not withdrawn. Only a directory import writes `confirmed_via`; a board found any other
 * way is not confirmed. A user's board goes through `addUserBoardRow`.
 */
export async function upsertBoards(
  tx: Tx,
  inputs: readonly BoardUpsert[],
): Promise<{ created: number; existing: number }> {
  if (inputs.length === 0) return { created: 0, existing: 0 };
  const known = await knownBoards(tx, inputs);
  const have = new Set(known.map(boardKey));
  const fresh = inputs.filter(
    (i, n) => !have.has(boardKey(i)) && inputs.findIndex((o) => boardKey(o) === boardKey(i)) === n,
  );
  const unconfirmed = known.filter(
    (b) => b.confirmed_via === null && b.confirm_blocked_at === null,
  );
  const ids = await importCompanies(tx, fresh);
  const lookups = unconfirmed.flatMap((b) => {
    const input = inputs.find((i) => boardKey(i) === boardKey(b));
    return input !== undefined && input.discoveredVia === 'directory' ? [{ b, input }] : [];
  });
  const byDomain = await companiesByDomain(
    tx,
    lookups.flatMap((l) => SAME_DOMAIN(l.input.domain) ?? []),
  );
  for (const { b, input } of lookups) await confirmByImport(tx, b, input, byDomain);
  if (fresh.length === 0) return { created: 0, existing: inputs.length };
  const inserted = await tx.execute(sql`
    INSERT INTO company_boards (company_id, ats, slug, url, health, discovered_via, confirmed_via)
    SELECT t.company_id, t.ats, t.slug, t.url, 'unknown', t.via,
           CASE WHEN t.via = 'directory' THEN 'import' END
    FROM jsonb_to_recordset(${JSON.stringify(
      fresh.map((r) => ({
        company_id: ids.get(boardKey(r)) ?? null,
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

export type BoardConfirmation = 'import' | 'domain_link' | 'staff';

/**
 * T-894 D7 (steps 1 and 2): a board becomes its company's own. Locks the board, sets its company and
 * `confirmed_via`, and moves its jobs to that company and always clears their dedupe fingerprint (the key holds the company's name, which an import may just have changed), so the
 * next dedupe pass groups them under the right key. Refuses `import` and `domain_link` while staff
 * have withdrawn the board (`confirm_blocked_at`); this is the one place that is checked.
 */
export async function setBoardConfirmation(
  tx: Tx,
  boardId: string,
  via: BoardConfirmation,
  companyId: string | null,
): Promise<'confirmed' | 'blocked' | 'missing'> {
  const r = await tx.execute<{ company_id: string | null; confirm_blocked_at: string | null }>(sql`
    SELECT company_id, confirm_blocked_at FROM company_boards WHERE id = ${boardId} FOR UPDATE`);
  const row = r.rows[0];
  if (row === undefined) return 'missing';
  if (via !== 'staff' && row.confirm_blocked_at !== null) return 'blocked';
  const company = companyId ?? row.company_id;
  await tx.execute(sql`
    UPDATE company_boards SET company_id = ${company}, confirmed_via = ${via} WHERE id = ${boardId}`);
  await tx.execute(sql`
    UPDATE jobs SET company_id = ${company}, dedupe_fingerprint = NULL, content_changed_at = now()
    WHERE board_id = ${boardId}`);
  return 'confirmed';
}

/**
 * A user adds a board (T-894 D1, D2, D3, D6). The board gets a company of its own, named by the
 * caller from the board's own data and never from the typed text, and counts as unconfirmed. The
 * person gets a `user_boards` row every time, also when the board exists already. `visible` says
 * whether everybody sees its jobs (a confirmed board), which is when the request ends as `exists`.
 */
export async function addUserBoardRow(
  tx: Tx,
  input: {
    readonly userId: string;
    readonly company: string;
    readonly normalizedName: string;
    readonly ats: string;
    readonly slug: string;
    readonly url?: string | undefined;
  },
): Promise<{ created: boolean; confirmed: boolean }> {
  let created = false;
  let board = await boardFor(tx, input.ats, input.slug);
  if (board === undefined) {
    const c = await tx.execute<{ id: string }>(sql`
      INSERT INTO companies (name, normalized_name) VALUES (${input.company}, ${input.normalizedName})
      RETURNING id`);
    const inserted = await tx.execute<{ id: string }>(sql`
      INSERT INTO company_boards (company_id, ats, slug, url, health, discovered_via)
      VALUES (${c.rows[0]?.id ?? null}, ${input.ats}, ${input.slug}, ${input.url ?? null}, 'unknown', 'user')
      ON CONFLICT (ats, slug) DO NOTHING RETURNING id`);
    created = inserted.rows.length > 0;
    if (!created && c.rows[0] !== undefined)
      await tx.execute(sql`DELETE FROM companies WHERE id = ${c.rows[0].id}`);
    board = created
      ? { id: inserted.rows[0]?.id ?? '', confirmed: false }
      : await boardFor(tx, input.ats, input.slug);
  }
  if (board === undefined) return { created: false, confirmed: false };
  await tx.execute(sql`
    INSERT INTO user_boards (user_id, board_id) VALUES (${input.userId}, ${board.id})
    ON CONFLICT DO NOTHING`);
  if (created) await notifyCrawlDue(tx);
  return { created, confirmed: board.confirmed };
}

async function boardFor(
  tx: Tx,
  ats: string,
  slug: string,
): Promise<{ id: string; confirmed: boolean } | undefined> {
  const r = await tx.execute<{ id: string; confirmed_via: string | null }>(sql`
    SELECT id, confirmed_via FROM company_boards WHERE ats = ${ats} AND slug = ${slug}`);
  const row = r.rows[0];
  return row === undefined ? undefined : { id: row.id, confirmed: row.confirmed_via !== null };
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
    INSERT INTO company_boards (ats, slug, health, discovered_via, confirmed_via)
    SELECT t.ats, t.slug, 'unknown', 'feed', 'import'
    FROM jsonb_to_recordset(${JSON.stringify(feeds)}::jsonb) AS t(ats text, slug text)
    ON CONFLICT (ats, slug) DO NOTHING`);
  return r.rowCount ?? 0;
}

/** Boards a person added that are not confirmed: their quota counts these (T-894 D3). */
export async function countUnconfirmedBoardsOf(tx: Tx, userId: string): Promise<number> {
  const r = await tx.execute<{ n: string }>(sql`
    SELECT count(*)::text AS n FROM user_boards u
    JOIN company_boards b ON b.id = u.board_id
    WHERE u.user_id = ${userId} AND b.confirmed_via IS NULL`);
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
