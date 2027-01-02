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
import { CLEAN_READ_SET, GONE_READ_SET, settleRetirement } from './board-retire.js';
import { boardsOnCompany, setBoardConfirmation } from './board-confirmation.js';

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

/** T-829: a retired board is probed once a month, in case it came back. */
const RETIRED_PROBE_DAYS = 30;

/** T-829: the retirement rules live in board-retire.ts; these names stay for older callers. */
export { GONE_READS as RETIRE_AFTER_GONE, RETIRE_AFTER_ERRORS } from './board-retire.js';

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

/** An import row with its source key (T-971 D1) and the board that already has that key. */
type Keyed = { readonly input: BoardUpsert; readonly key: string; readonly board?: KnownBoard };

/**
 * Looks every input up by its source key, which the database derives (`app_source_key`), so a
 * board written another way (`Acme` for `acme`) is the board we know and not a new one.
 */
async function keyed(tx: Tx, inputs: readonly BoardUpsert[]): Promise<Keyed[]> {
  const rows = inputs.map((i, n) => ({ n, ats: i.ats, slug: i.slug, url: i.url ?? null }));
  const r = await tx.execute<Partial<KnownBoard> & { n: number; key: string }>(sql`
    SELECT t.n, k.key, b.id, b.ats, b.slug, b.company_id, b.confirmed_via, b.confirm_blocked_at
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS t(n int, ats text, slug text, url text)
    CROSS JOIN LATERAL (SELECT app_source_key(t.ats, t.slug, t.url) AS key) k
    LEFT JOIN company_boards b ON b.source_key = k.key
    ORDER BY t.n`);
  return r.rows.flatMap(({ n, key, ...b }) => {
    const input = inputs[n];
    if (input === undefined) return [];
    return [b.id == null ? { input, key } : { input, key, board: b as KnownBoard }];
  });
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

/**
 * The company each new board of an import gets (T-894 D2): the existing one with the same domain,
 * else a new one. Boards of one batch share a company only through the same domain; a board with no
 * domain gets a company of its own, whatever its name.
 */
async function importCompanies(tx: Tx, fresh: readonly Keyed[]): Promise<Map<string, string>> {
  const domains = [...new Set(fresh.flatMap((f) => SAME_DOMAIN(f.input.domain) ?? []))];
  const byDomain = await companiesByDomain(tx, domains);
  const ids = new Map<string, string>();
  for (const { input: i, key } of fresh) {
    const domain = SAME_DOMAIN(i.domain);
    const shared = domain === null ? undefined : byDomain.get(domain);
    if (shared !== undefined) {
      ids.set(key, shared);
      continue;
    }
    const r = await tx.execute<{ id: string }>(sql`
      INSERT INTO companies (name, normalized_name, domain)
      VALUES (${i.company}, ${i.normalizedName}, ${domain}) RETURNING id`);
    const id = r.rows[0]?.id;
    if (id === undefined) continue;
    ids.set(key, id);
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
  // Rename the board's company only when the board is alone on it: a company from before this
  // change may be a real one (Stripe) that other boards share.
  if (attach === undefined && own !== null && (await boardsOnCompany(tx, own)) === 1) {
    await tx.execute(sql`
      UPDATE companies SET name = ${input.company}, normalized_name = ${input.normalizedName},
        domain = coalesce(domain, ${domain}) WHERE id = ${own}`);
  }
  await setBoardConfirmation(tx, board.id, 'import', attach ?? own);
  // The company the board leaves stays: the worker cannot see other people's rows (answers,
  // exclusions), so it cannot know the company is unused. Part 2's name check ignores empty ones.
}

/**
 * Inserts missing boards (and their companies, T-894 D2). A board is known by its source key
 * (T-971 D1), so one written another way is left untouched like any existing board, except that a
 * directory import confirms a board nobody had confirmed yet and that staff have not withdrawn.
 * Only a directory import writes `confirmed_via`; a board found any other way is not confirmed. A
 * user's board goes through `addUserBoardRow`.
 */
export async function upsertBoards(
  tx: Tx,
  inputs: readonly BoardUpsert[],
): Promise<{ created: number; existing: number }> {
  if (inputs.length === 0) return { created: 0, existing: 0 };
  const all = await keyed(tx, inputs);
  const first = new Set<string>();
  const fresh = all.filter((k) => {
    if (k.board !== undefined || first.has(k.key)) return false;
    first.add(k.key);
    return true;
  });
  const ids = await importCompanies(tx, fresh);
  const confirmed = new Set<string>();
  const lookups = all.flatMap((k) => {
    const b = k.board;
    if (b === undefined || b.confirmed_via !== null || b.confirm_blocked_at !== null) return [];
    if (k.input.discoveredVia !== 'directory' || confirmed.has(b.id)) return [];
    confirmed.add(b.id);
    return [{ b, input: k.input }];
  });
  const byDomain = await companiesByDomain(
    tx,
    lookups.flatMap((l) => SAME_DOMAIN(l.input.domain) ?? []),
  );
  for (const { b, input } of lookups) await confirmByImport(tx, b, input, byDomain);
  if (fresh.length === 0) return { created: 0, existing: inputs.length };
  // No conflict target: the row may collide on (ats, slug) or on the source key.
  const inserted = await tx.execute(sql`
    INSERT INTO company_boards (company_id, ats, slug, url, health, discovered_via, confirmed_via)
    SELECT t.company_id, t.ats, t.slug, t.url, 'unknown', t.via,
           CASE WHEN t.via = 'directory' THEN 'import' END
    FROM jsonb_to_recordset(${JSON.stringify(
      fresh.map(({ input: r, key }) => ({
        company_id: ids.get(key) ?? null,
        ats: r.ats,
        slug: r.slug,
        url: r.url ?? null,
        via: r.discoveredVia,
      })),
    )}::jsonb) AS t(company_id uuid, ats text, slug text, url text, via text)
    ON CONFLICT DO NOTHING`);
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
      UPDATE company_boards SET retired_at = now(), retired_by = 'feed_off'
      WHERE discovered_via = 'feed' AND retired_at IS NULL AND ats IN (SELECT jsonb_array_elements_text(${JSON.stringify(off)}::jsonb))`);
  if (feeds.length === 0) return 0;
  await tx.execute(sql`
    UPDATE company_boards SET retired_at = NULL, retired_by = NULL
    WHERE discovered_via = 'feed' AND retired_at IS NOT NULL AND retired_by IS DISTINCT FROM 'operator'
      AND ats IN (SELECT jsonb_array_elements_text(${JSON.stringify(feeds.map((f) => f.ats))}::jsonb))`);
  const r = await tx.execute(sql`
    INSERT INTO company_boards (ats, slug, health, discovered_via, confirmed_via)
    SELECT t.ats, t.slug, 'unknown', 'feed', 'import'
    FROM jsonb_to_recordset(${JSON.stringify(feeds)}::jsonb) AS t(ats text, slug text)
    ON CONFLICT (ats, slug) DO NOTHING`);
  return r.rowCount ?? 0;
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
  if (outcome.kind === 'gone') await settleRetirement(tx, boardId, 'gone');
  else if (outcome.kind === 'error') await settleRetirement(tx, boardId, 'errors');
}

/**
 * T-828 D2: a probe sees only whether the address answers. A board whose listing fails for a reason
 * the probe cannot see keeps its health and failure count, so a good probe cannot hide it.
 */
const LISTING_ONLY = sql`fail_reason IN ('shape_changed', 'shape_unreadable', 'too_large',
  'not_json', 'no_connector')`;
const PROBE_OK = sql`health = CASE WHEN ${LISTING_ONLY} THEN health ELSE 'ok' END,
  failure_count = CASE WHEN ${LISTING_ONLY} THEN failure_count ELSE 0 END`;

function healthSet(outcome: ProbeOutcome) {
  switch (outcome.kind) {
    case 'ok':
      return sql`${PROBE_OK}, last_checked_at = now(),
        etag = coalesce(${outcome.etag ?? null}, etag), ${CLEAN_READ_SET}`;
    case 'not_modified':
      return sql`${PROBE_OK}, last_checked_at = now(), ${CLEAN_READ_SET}`;
    case 'gone':
      return sql`${GONE_READ_SET}, last_checked_at = now()`;
    case 'error':
      return sql`health = 'degraded', failure_count = failure_count + 1, last_checked_at = now()`;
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
      WHERE due_at IS NULL
        AND (retired_at IS NULL
             OR (retired_reason = 'gone' AND last_checked_at <= now() - make_interval(days => ${RETIRED_PROBE_DAYS})))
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
