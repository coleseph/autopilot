/**
 * Persistence for the checker of found sources (T-971 D4, D5). Call inside
 * withSystemTx(scope 'discovery'); no network I/O inside that transaction.
 *
 * A claim is a lease on the candidate row: `next_check_at` is moved an hour ahead and that value is
 * the token. Every decision is fenced on it, so a candidate two workers took decides once, and a
 * checker that was slow writes nothing. `acceptCandidate` is the only code of the source finder
 * that writes `company_boards`; nothing here writes `jobs`.
 *
 * A board the checker adds follows T-894 section 7: a company of its own, named from the board's
 * address, and `confirmed_via` null, so its jobs reach nobody until the board is confirmed.
 */
import { sql } from 'drizzle-orm';
import { addUnconfirmedBoardRow } from './board-confirmation.js';
import { clockAt } from './crawl-hold.js';
import { notifyCrawlDue } from './crawl-lanes.js';
import type { Tx } from './tx.js';

export interface CandidateClaim {
  readonly id: string;
  readonly key: string;
  readonly url: string;
  readonly finder: string;
  readonly companyHint: string | null;
  readonly attempts: number;
  /** The lease token: the row's `next_check_at` as this claim set it. */
  readonly heldUntil: string;
}

export type CandidateRejectReason =
  | 'forbidden_host'
  | 'terms'
  | 'robots_disallowed'
  | 'robots_unreadable'
  | 'not_live'
  | 'no_jobs'
  | 'bot_check'
  | 'unsupported';

const CLAIM_MINUTES = 60;

/** Claims up to `limit` proposed candidates that are due, the longest waiting first. */
export async function claimCandidates(
  tx: Tx,
  limit: number,
  now?: Date | null,
): Promise<CandidateClaim[]> {
  const at = clockAt(now);
  const r = await tx.execute<{
    id: string;
    key: string;
    url: string;
    finder: string;
    company_hint: string | null;
    attempts: number;
    held_until: string;
  }>(sql`
    WITH due AS (
      SELECT id FROM source_candidates
       WHERE status = 'proposed' AND next_check_at <= ${at}
       ORDER BY next_check_at, id LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    UPDATE source_candidates c
       SET next_check_at = ${at} + make_interval(mins => ${CLAIM_MINUTES})
      FROM due WHERE c.id = due.id
    RETURNING c.id, c.source_key AS key, c.url, c.finder, c.company_hint, c.attempts,
              c.next_check_at::text AS held_until`);
  return r.rows
    .map((x) => ({
      id: x.id,
      key: x.key,
      url: x.url,
      finder: x.finder,
      companyHint: x.company_hint,
      attempts: x.attempts,
      heldUntil: x.held_until,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

const held = (c: CandidateClaim) =>
  sql`id = ${c.id} AND status = 'proposed' AND next_check_at = ${c.heldUntil}::timestamptz`;

/** Gives a claim back untouched (the shared budget was down): due again at once. */
export async function releaseCandidate(
  tx: Tx,
  claim: CandidateClaim,
  now?: Date | null,
): Promise<boolean> {
  const r = await tx.execute(sql`
    UPDATE source_candidates SET next_check_at = ${clockAt(now)} WHERE ${held(claim)}`);
  return (r.rowCount ?? 0) > 0;
}

/** Turns the candidate down. False when the claim was lost: nothing was written. */
export async function rejectCandidate(
  tx: Tx,
  claim: CandidateClaim,
  reason: CandidateRejectReason,
  now?: Date | null,
): Promise<boolean> {
  const r = await tx.execute(sql`
    UPDATE source_candidates
       SET status = 'rejected', reason = ${reason}, decided_at = ${clockAt(now)}, next_check_at = NULL
     WHERE ${held(claim)}`);
  return (r.rowCount ?? 0) > 0;
}

/**
 * A failure that may pass (D5): tried again after `retryDays[attempts]` days, and turned down for
 * good once every retry is used. Returns what happened, or `lost`.
 */
export async function retryCandidate(
  tx: Tx,
  claim: CandidateClaim,
  reason: Extract<CandidateRejectReason, 'robots_unreadable' | 'not_live'>,
  retryDays: readonly number[],
  now?: Date | null,
): Promise<'retry' | 'rejected' | 'lost'> {
  const days = retryDays[claim.attempts];
  if (days === undefined)
    return (await rejectCandidate(tx, claim, reason, now)) ? 'rejected' : 'lost';
  const r = await tx.execute(sql`
    UPDATE source_candidates
       SET attempts = attempts + 1, reason = ${reason},
           next_check_at = ${clockAt(now)} + make_interval(days => ${days})
     WHERE ${held(claim)}`);
  return (r.rowCount ?? 0) > 0 ? 'retry' : 'lost';
}

/** The candidate is a board we have under another address (D4 step 5). */
export async function duplicateCandidate(
  tx: Tx,
  claim: CandidateClaim,
  boardId: string,
  now?: Date | null,
): Promise<boolean> {
  const r = await tx.execute(sql`
    UPDATE source_candidates
       SET status = 'duplicate', reason = ${`same_jobs_as:${boardId}`},
           decided_at = ${clockAt(now)}, next_check_at = NULL
     WHERE ${held(claim)}`);
  return (r.rowCount ?? 0) > 0;
}

export type AcceptOutcome =
  | { readonly kind: 'accepted'; readonly boardId: string }
  /** Another writer stored a board with this key first (review condition 2). */
  | { readonly kind: 'duplicate'; readonly boardId: string }
  | { readonly kind: 'lost' };

/**
 * The candidate becomes a board, due now in its normal lane (the insert trigger sets the lane, the
 * host and the source key). The candidate row is locked first, so a lost claim inserts nothing.
 * When a board with the same source key exists already, whoever wrote it, no second board is made:
 * the candidate ends as a duplicate of that board.
 */
export async function acceptCandidate(
  tx: Tx,
  claim: CandidateClaim,
  board: {
    readonly ats: string;
    readonly slug: string;
    readonly url: string;
    readonly company: string;
    readonly normalizedName: string;
    /** The retired or failing board whose employer this is, when step 5 found one. */
    readonly movedFromBoardId?: string | undefined;
  },
  now?: Date | null,
): Promise<AcceptOutcome> {
  const locked = await tx.execute(sql`
    SELECT 1 FROM source_candidates WHERE ${held(claim)} FOR UPDATE`);
  if (locked.rows.length === 0) return { kind: 'lost' };
  const at = clockAt(now);
  const boardId = await addUnconfirmedBoardRow(tx, {
    company: board.company,
    normalizedName: board.normalizedName,
    ats: board.ats,
    slug: board.slug,
    url: board.url,
    discoveredVia: claim.finder,
    dueAt: at,
  });
  if (boardId === undefined) {
    const existing = await tx.execute<{ id: string }>(sql`
      SELECT id FROM company_boards WHERE source_key = ${claim.key}`);
    const existingId = existing.rows[0]?.id;
    if (existingId === undefined) return { kind: 'lost' };
    await duplicateCandidate(tx, claim, existingId, now);
    return { kind: 'duplicate', boardId: existingId };
  }
  await tx.execute(sql`
    UPDATE source_candidates
       SET status = 'accepted', reason = NULL, board_id = ${boardId}, decided_at = ${at},
           next_check_at = NULL, moved_from_board_id = ${board.movedFromBoardId ?? null}
     WHERE id = ${claim.id}`);
  await notifyCrawlDue(tx);
  return { kind: 'accepted', boardId };
}

export type KnownBoardJobs = {
  readonly boardId: string;
  /** Retired, or failing for several reads in a row: a board an employer may have left. */
  readonly leaving: boolean;
  readonly title: string | null;
  readonly location: string | null;
};

const MAX_HINT_BOARDS = 10;
const MAX_JOBS_PER_BOARD = 500;
const FAILING_AFTER = 3;

/**
 * The jobs of the boards whose company matches the hint by domain or by normalized name (D4 step
 * 5): the open jobs of a live board, the latest jobs of a retired one. A company a person added is
 * never matched (review condition 5), and neither is the candidate's own key.
 */
export async function jobsOfHintedBoards(
  tx: Tx,
  hint: { readonly domain: string; readonly normalizedName: string; readonly exceptKey: string },
): Promise<KnownBoardJobs[]> {
  const r = await tx.execute<{
    board_id: string;
    leaving: boolean;
    title: string | null;
    location: string | null;
  }>(sql`
    WITH boards AS (
      SELECT b.id, (b.retired_at IS NOT NULL) AS retired,
             (b.retired_at IS NOT NULL
               OR (b.health IN ('gone', 'degraded', 'failing') AND b.failure_count >= ${FAILING_AFTER})) AS leaving
        FROM companies c JOIN company_boards b ON b.company_id = c.id
       WHERE c.added_by_user_id IS NULL
         AND b.confirmed_via IS NOT NULL
         AND b.source_key IS DISTINCT FROM ${hint.exceptKey}
         AND ((${hint.domain} <> '' AND lower(c.domain) = ${hint.domain})
           OR (${hint.normalizedName} <> '' AND c.normalized_name = ${hint.normalizedName}))
       ORDER BY b.id LIMIT ${MAX_HINT_BOARDS})
    SELECT b.id AS board_id, b.leaving, j.title, j.location
      FROM boards b
      LEFT JOIN LATERAL (
        SELECT title, location FROM jobs j
         WHERE j.board_id = b.id AND (b.retired OR j.closed_at IS NULL)
         ORDER BY j.last_seen_at DESC NULLS LAST, j.id DESC LIMIT ${MAX_JOBS_PER_BOARD}) j ON true
     ORDER BY b.id`);
  return r.rows.map((x) => ({
    boardId: x.board_id,
    leaving: x.leaving,
    title: x.title,
    location: x.location,
  }));
}

/**
 * D5: a finder saw the key again. A permanent rejection older than `afterDays` is proposed anew,
 * except one for the host or its terms, which stands while the rule does. A duplicate is checked
 * again only when the board it duplicates has been retired. Returns how many were reopened.
 */
export async function reopenCandidates(
  tx: Tx,
  keys: readonly string[],
  afterDays: number,
  now?: Date | null,
): Promise<number> {
  if (keys.length === 0) return 0;
  const at = clockAt(now);
  const r = await tx.execute(sql`
    UPDATE source_candidates c
       SET status = 'proposed', reason = NULL, attempts = 0, decided_at = NULL, next_check_at = ${at}
     WHERE c.source_key IN (SELECT jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))
       AND ((c.status = 'rejected' AND c.reason NOT IN ('forbidden_host', 'terms')
             AND c.decided_at <= ${at} - make_interval(days => ${afterDays}))
         OR (c.status = 'duplicate' AND EXISTS (
               SELECT 1 FROM company_boards b
                WHERE b.id::text = substring(c.reason from 14) AND b.retired_at IS NOT NULL)))`);
  return r.rowCount ?? 0;
}
