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

export type BudgetDenial = 'user' | 'route' | 'batches';

export type BudgetReserveResult =
  | { readonly ok: true; readonly reservationId: string }
  | { readonly ok: false; readonly denied: BudgetDenial };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function micros(n: number, what: string): number {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${what} must be a non-negative integer`);
  return n;
}

function reserveResult(row: { reservation_id: string | null; denied: string | null } | undefined) {
  if (row === undefined) throw new Error('llm_budget_reserve returned no row');
  if (row.reservation_id !== null && UUID_RE.test(row.reservation_id))
    return { ok: true, reservationId: row.reservation_id } as const;
  if (row.denied === 'user' || row.denied === 'route' || row.denied === 'batches')
    return { ok: false, denied: row.denied } as const;
  throw new Error('llm_budget_reserve returned an unexpected row');
}

interface ReserveRow extends Record<string, unknown> {
  reservation_id: string | null;
  denied: string | null;
}

/** Holds `worstMicros` for the transaction's user on `route` if both daily limits allow it. */
export async function reserveUserBudget(
  tx: Tx,
  req: {
    readonly route: string;
    readonly worstMicros: number;
    readonly userLimitMicros: number;
    readonly routeLimitMicros: number;
  },
): Promise<BudgetReserveResult> {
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
  req: { readonly route: string; readonly worstMicros: number; readonly routeLimitMicros: number },
): Promise<BudgetReserveResult> {
  const res = await tx.execute<ReserveRow>(sql`
    SELECT reservation_id, denied FROM llm_budget_reserve_shared(
      ${req.route}, ${micros(req.worstMicros, 'worst')}::bigint,
      ${micros(req.routeLimitMicros, 'route limit')}::bigint)`);
  return reserveResult(res.rows[0]);
}

/** Longest batch hold the database accepts (it clamps to this too). */
export const MAX_BATCH_HOLD_SECONDS = 26 * 3600;
/** At most this many open batch holds per route; the database refuses a further one. */
export const MAX_OPEN_BATCHES_PER_ROUTE = 2;

/**
 * Holds `worstMicros` for one batch of a shared route for `holdSeconds` (clamped to 26 h). Needs
 * system scope `llm_ledger_shared`. Denied 'batches' when the route already has 2 open batch holds.
 */
export async function reserveBatchBudget(
  tx: Tx,
  req: {
    readonly route: string;
    readonly worstMicros: number;
    readonly routeLimitMicros: number;
    readonly holdSeconds: number;
  },
): Promise<BudgetReserveResult> {
  if (!Number.isInteger(req.holdSeconds) || req.holdSeconds < 60)
    throw new Error('hold seconds must be an integer of at least 60');
  const res = await tx.execute<ReserveRow>(sql`
    SELECT reservation_id, denied FROM llm_budget_reserve_shared(
      ${req.route}, ${micros(req.worstMicros, 'worst')}::bigint,
      ${micros(req.routeLimitMicros, 'route limit')}::bigint,
      ${Math.min(req.holdSeconds, MAX_BATCH_HOLD_SECONDS)}::integer)`);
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

export interface OpenBatch {
  readonly id: string;
  readonly providerBatchId: string;
  readonly itemKeys: readonly string[];
  readonly reservationId: string;
  readonly createdAt: Date;
}

const BATCH_STATES = ['collected', 'expired', 'failed'] as const;
export type BatchEndState = (typeof BATCH_STATES)[number];

/** Records a submitted batch (system scope `llm_batch_run`). Returns the llm_batches id. */
export async function recordBatch(
  tx: Tx,
  req: {
    readonly route: string;
    readonly providerBatchId: string;
    readonly itemKeys: readonly string[];
    readonly reservationId: string;
  },
): Promise<string> {
  if (!UUID_RE.test(req.reservationId)) throw new Error('bad reservation id');
  const keys = sql.join(
    req.itemKeys.map((k) => sql`${k}`),
    sql`, `,
  );
  const res = await tx.execute<{ id: string }>(sql`
    SELECT llm_batch_create(${req.route}, ${req.providerBatchId}, ARRAY[${keys}]::text[],
                            ${req.reservationId}::uuid) AS id`);
  const id = res.rows[0]?.id;
  if (id === undefined || !UUID_RE.test(id)) throw new Error('llm_batch_create returned no id');
  return id;
}

interface OpenBatchRow extends Record<string, unknown> {
  id: string;
  provider_batch_id: string;
  item_keys: string[];
  reservation_id: string;
  created_at: Date | string;
}

/** The open batches of a route, oldest first (system scope `llm_batch_run`). */
export async function listOpenBatches(tx: Tx, route: string): Promise<readonly OpenBatch[]> {
  const res = await tx.execute<OpenBatchRow>(sql`SELECT * FROM llm_batch_open(${route})`);
  return res.rows.map((r) => ({
    id: r.id,
    providerBatchId: r.provider_batch_id,
    itemKeys: r.item_keys,
    reservationId: r.reservation_id,
    createdAt: new Date(r.created_at),
  }));
}

/** Moves an open batch to its end state; idempotent for the same state, false for another. */
export async function markBatch(tx: Tx, id: string, state: BatchEndState): Promise<boolean> {
  if (!UUID_RE.test(id)) throw new Error('bad batch id');
  if (!BATCH_STATES.includes(state)) throw new Error('bad batch state');
  const res = await tx.execute<{ ok: boolean | null }>(
    sql`SELECT llm_batch_mark(${id}::uuid, ${state}) AS ok`,
  );
  return res.rows[0]?.ok === true;
}
