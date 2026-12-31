/**
 * Atomic model budgets and the shared response cache (T-712, migration 0049).
 *
 * The budget tables have no grants for the app or worker roles: every read and write goes
 * through the `llm_budget_*` SECURITY DEFINER functions, which take the user from
 * `app_current_user_id()` (never from a parameter), clamp every amount, and count only open
 * reservations that have not expired. Each helper runs inside a short transaction the caller
 * opened (withUserTx for a user's call, withSystemTx scope `llm_ledger_shared` for a shared one);
 * never hold that transaction across the model call.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export type BudgetDenial = 'user' | 'route' | 'batches' | 'pot';

/** Whose share of the day a hold counts against (T-980): someone waits for it, or it runs by itself. */
export type BudgetShare = 'people' | 'background';

export type BudgetReserveResult =
  | {
      readonly ok: true;
      readonly reservationId: string;
      /** How full the route and the pot are with this hold counted, in permille (v2 holds only). */
      readonly routePermille?: number;
      readonly potPermille?: number | null;
    }
  | { readonly ok: false; readonly denied: BudgetDenial };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function micros(n: number, what: string): number {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${what} must be a non-negative integer`);
  return n;
}

function reserveResult(row: ReserveRow | undefined): BudgetReserveResult {
  if (row === undefined) throw new Error('llm_budget_reserve returned no row');
  if (row.reservation_id !== null && UUID_RE.test(row.reservation_id)) {
    if (row.route_permille === undefined) return { ok: true, reservationId: row.reservation_id };
    return {
      ok: true,
      reservationId: row.reservation_id,
      routePermille: Number(row.route_permille),
      potPermille: row.pot_permille === null ? null : Number(row.pot_permille),
    };
  }
  if (
    row.denied === 'user' ||
    row.denied === 'route' ||
    row.denied === 'batches' ||
    row.denied === 'pot'
  )
    return { ok: false, denied: row.denied };
  throw new Error('llm_budget_reserve returned an unexpected row');
}

interface ReserveRow extends Record<string, unknown> {
  reservation_id: string | null;
  denied: string | null;
  /** Only the v2 functions return these. */
  route_permille?: number | null;
  pot_permille?: number | null;
}

/** A hold's share and pot (T-980). Absent: the v1 functions, which count as `people` with no pot. */
export interface BudgetShareOptions {
  readonly share: BudgetShare;
  /** The pot's limit for today; null means no pot (part 1 of T-980). */
  readonly potLimitMicros: number | null;
}

/** Holds `worstMicros` for the transaction's user on `route` if both daily limits allow it. */
export async function reserveUserBudget(
  tx: Tx,
  req: {
    readonly route: string;
    readonly worstMicros: number;
    readonly userLimitMicros: number;
    readonly routeLimitMicros: number;
    readonly shareOptions?: BudgetShareOptions;
  },
): Promise<BudgetReserveResult> {
  if (req.shareOptions !== undefined) {
    const res = await tx.execute<ReserveRow>(sql`
      SELECT reservation_id, denied, route_permille, pot_permille FROM llm_budget_reserve_v2(
        ${req.route}, ${micros(req.worstMicros, 'worst')}::bigint,
        ${micros(req.userLimitMicros, 'user limit')}::bigint,
        ${micros(req.routeLimitMicros, 'route limit')}::bigint,
        ${req.shareOptions.share}::text,
        ${req.shareOptions.potLimitMicros === null ? null : micros(req.shareOptions.potLimitMicros, 'pot limit')}::bigint)`);
    return reserveResult(res.rows[0]);
  }
  const res = await tx.execute<ReserveRow>(sql`
    SELECT reservation_id, denied FROM llm_budget_reserve(
      ${req.route}, ${micros(req.worstMicros, 'worst')}::bigint,
      ${micros(req.userLimitMicros, 'user limit')}::bigint,
      ${micros(req.routeLimitMicros, 'route limit')}::bigint)`);
  return reserveResult(res.rows[0]);
}

/** Holds `worstMicros` for a shared, user-less call. Needs system scope `llm_ledger_shared`. */
export async function reserveSharedBudget(
  tx: Tx,
  req: {
    readonly route: string;
    readonly worstMicros: number;
    readonly routeLimitMicros: number;
    /**
     * A batch hold (T-713 part 3): lasts this many seconds (the function clamps it to 15 minutes
     * .. 26 hours) and counts against the route's cap of 2 open batch holds. Absent: a normal
     * 15-minute hold for one call.
     */
    readonly batchHoldSeconds?: number;
    /**
     * T-980: the pot's limit (null: no pot yet). Present: the v2 function, which counts the hold as
     * background spend; absent: the v1 functions.
     */
    readonly potLimitMicros?: number | null;
  },
): Promise<BudgetReserveResult> {
  if (req.potLimitMicros !== undefined) {
    const res = await tx.execute<ReserveRow>(sql`
      SELECT reservation_id, denied, route_permille, pot_permille FROM llm_budget_reserve_shared_v2(
        ${req.route}, ${micros(req.worstMicros, 'worst')}::bigint,
        ${micros(req.routeLimitMicros, 'route limit')}::bigint,
        ${req.potLimitMicros === null ? null : micros(req.potLimitMicros, 'pot limit')}::bigint,
        ${req.batchHoldSeconds === undefined ? null : micros(req.batchHoldSeconds, 'hold seconds')}::integer)`);
    return reserveResult(res.rows[0]);
  }
  if (req.batchHoldSeconds !== undefined) {
    const res = await tx.execute<ReserveRow>(sql`
      SELECT reservation_id, denied FROM llm_budget_reserve_shared(
        ${req.route}, ${micros(req.worstMicros, 'worst')}::bigint,
        ${micros(req.routeLimitMicros, 'route limit')}::bigint,
        ${micros(req.batchHoldSeconds, 'hold seconds')}::integer)`);
    return reserveResult(res.rows[0]);
  }
  const res = await tx.execute<ReserveRow>(sql`
    SELECT reservation_id, denied FROM llm_budget_reserve_shared(
      ${req.route}, ${micros(req.worstMicros, 'worst')}::bigint,
      ${micros(req.routeLimitMicros, 'route limit')}::bigint)`);
  return reserveResult(res.rows[0]);
}

function closed(row: { ok: boolean | null } | undefined, what: string): void {
  if (row?.ok !== true) throw new Error(`${what}: no open reservation of this owner`);
}

/**
 * Closes a reservation with its real cost (settle) or with none (release). Idempotent: closing
 * it again the same way succeeds; a reservation of another owner, or one closed the other way,
 * throws. `shared` selects the user-less functions (worker only).
 */
export async function settleBudget(
  tx: Tx,
  req: { readonly reservationId: string; readonly actualMicros: number; readonly shared: boolean },
): Promise<void> {
  if (!UUID_RE.test(req.reservationId)) throw new Error('bad reservation id');
  const actual = micros(req.actualMicros, 'actual');
  const res = req.shared
    ? await tx.execute<{ ok: boolean | null }>(
        sql`SELECT llm_budget_settle_shared(${req.reservationId}::uuid, ${actual}::bigint) AS ok`,
      )
    : await tx.execute<{ ok: boolean | null }>(
        sql`SELECT llm_budget_settle(${req.reservationId}::uuid, ${actual}::bigint) AS ok`,
      );
  closed(res.rows[0], 'settle');
}

export async function releaseBudget(
  tx: Tx,
  req: { readonly reservationId: string; readonly shared: boolean },
): Promise<void> {
  if (!UUID_RE.test(req.reservationId)) throw new Error('bad reservation id');
  const res = req.shared
    ? await tx.execute<{ ok: boolean | null }>(
        sql`SELECT llm_budget_release_shared(${req.reservationId}::uuid) AS ok`,
      )
    : await tx.execute<{ ok: boolean | null }>(
        sql`SELECT llm_budget_release(${req.reservationId}::uuid) AS ok`,
      );
  closed(res.rows[0], 'release');
}

/**
 * Visitors without an account (T-863 D7): one pot for all of them. The functions write the route
 * name themselves and close only holds that carry it. Needs system scope `llm_guest`.
 */
export async function reserveGuestBudget(
  tx: Tx,
  req: { readonly worstMicros: number; readonly limitMicros: number },
): Promise<BudgetReserveResult> {
  const res = await tx.execute<ReserveRow>(sql`
    SELECT reservation_id, denied FROM llm_budget_reserve_guest(
      ${micros(req.worstMicros, 'worst')}::bigint, ${micros(req.limitMicros, 'limit')}::bigint)`);
  return reserveResult(res.rows[0]);
}

/** Settles a visitor's hold with its real cost, or releases it when `actualMicros` is null. */
export async function closeGuestBudget(
  tx: Tx,
  req: { readonly reservationId: string; readonly actualMicros: number | null },
): Promise<void> {
  if (!UUID_RE.test(req.reservationId)) throw new Error('bad reservation id');
  const id = req.reservationId;
  const res = await tx.execute<{ ok: boolean | null }>(
    req.actualMicros === null
      ? sql`SELECT llm_budget_release_guest(${id}::uuid) AS ok`
      : sql`SELECT llm_budget_settle_guest(${id}::uuid, ${micros(req.actualMicros, 'actual')}::bigint) AS ok`,
  );
  closed(res.rows[0], 'close');
}

const SHARED_KEY_RE = /^shared:[0-9a-f]{24}$/;

/** Reads a live shared cache entry, or undefined. Only `shared:` keys are ever stored. */
export async function getSharedCacheEntry(tx: Tx, key: string): Promise<unknown> {
  if (!SHARED_KEY_RE.test(key)) return undefined;
  const res = await tx.execute<{ value: unknown }>(sql`
    SELECT value FROM llm_response_cache WHERE cache_key = ${key} AND expires_at > now()`);
  return res.rows[0]?.value;
}

/** Stores a shared cache entry for `ttlSeconds`; a non-shared key throws. */
export async function putSharedCacheEntry(
  tx: Tx,
  entry: {
    readonly key: string;
    readonly route: string;
    readonly value: unknown;
    readonly ttlSeconds: number;
  },
): Promise<void> {
  if (!SHARED_KEY_RE.test(entry.key)) throw new Error('only shared: keys go in the shared cache');
  if (!Number.isInteger(entry.ttlSeconds) || entry.ttlSeconds < 1 || entry.ttlSeconds > 30 * 86_400)
    throw new Error('ttl out of range');
  await tx.execute(sql`
    INSERT INTO llm_response_cache (cache_key, route, value, expires_at)
    VALUES (${entry.key}, ${entry.route}, ${JSON.stringify(entry.value)}::jsonb,
            now() + make_interval(secs => ${entry.ttlSeconds}))
    ON CONFLICT (cache_key) DO UPDATE
      SET route = EXCLUDED.route, value = EXCLUDED.value, expires_at = EXCLUDED.expires_at`);
}

/**
 * What is left of a shared route's budget for today, in micro-dollars: the limit less settled
 * spend and every open hold. Needs system scope `llm_ledger_shared`. Reads only; never a hold.
 */
export async function routeBudgetRemaining(
  tx: Tx,
  req: {
    readonly route: string;
    readonly routeLimitMicros: number;
    /** T-980: also bound by what the background pot has left (null: the route alone). */
    readonly potLimitMicros?: number | null;
  },
): Promise<number> {
  if (req.potLimitMicros !== undefined) {
    const r2 = await tx.execute<{ remaining: string | number | null }>(sql`
      SELECT llm_budget_remaining_v2(${req.route}, ${micros(req.routeLimitMicros, 'route limit')}::bigint,
        ${req.potLimitMicros === null ? null : micros(req.potLimitMicros, 'pot limit')}::bigint) AS remaining`);
    const m = Number(r2.rows[0]?.remaining);
    if (!Number.isFinite(m) || m < 0) throw new Error('llm_budget_remaining_v2 returned no amount');
    return m;
  }
  const res = await tx.execute<{ remaining: string | number | null }>(sql`
    SELECT llm_budget_remaining(${req.route}, ${micros(req.routeLimitMicros, 'route limit')}::bigint)
      AS remaining`);
  const n = Number(res.rows[0]?.remaining);
  if (!Number.isFinite(n) || n < 0) throw new Error('llm_budget_remaining returned no amount');
  return n;
}

/** How many different people had model spend in the last seven UTC days (T-980 D5): one number. */
export async function llmActiveUsers(tx: Tx): Promise<number> {
  const res = await tx.execute<{ n: number | string | null }>(sql`SELECT llm_active_users() AS n`);
  const n = Number(res.rows[0]?.n);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('llm_active_users returned no number');
  return n;
}
