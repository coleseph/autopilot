/**
 * Postgres budget store and shared response cache over @autopilot/db (T-712, migration 0049).
 * Every operation is its own short transaction, opened after the previous one committed and
 * never across the model call or a retry: reserve before the call, settle or release after.
 * User calls run in the user's transaction; shared calls in the `llm_ledger_shared` scope.
 */
import {
  getSharedCacheEntry,
  putSharedCacheEntry,
  releaseBudget,
  reserveSharedBudget,
  reserveUserBudget,
  settleBudget,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { BATCH_HOLD_HOURS, type BudgetStore } from './budget.js';
import type { ResponseCache } from './cache.js';

import { currentOrigin } from '@autopilot/observability';
function sharedTx<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'llm_ledger_shared', reason, trace: currentOrigin() }, fn);
}

export function createDbBudget(data: DataAccess): BudgetStore {
  return {
    async reserve(req) {
      const r =
        req.userId === null
          ? await sharedTx(data, `budget hold for shared route ${req.route}`, (tx) =>
              reserveSharedBudget(tx, {
                route: req.route,
                worstMicros: req.worstMicros,
                routeLimitMicros: req.routeLimitMicros,
                // Shared calls spend the background share and its pot.
                potLimitMicros: req.potLimitMicros ?? null,
                ...(req.batch === true ? { batchHoldSeconds: BATCH_HOLD_HOURS * 3600 } : {}),
              }),
            )
          : await data.withUserTx(req.userId, (tx) =>
              reserveUserBudget(tx, {
                route: req.route,
                worstMicros: req.worstMicros,
                userLimitMicros: req.userLimitMicros,
                routeLimitMicros: req.routeLimitMicros,
                shareOptions: {
                  share: req.share ?? 'people',
                  potLimitMicros: req.potLimitMicros ?? null,
                },
              }),
            );
      return r.ok
        ? {
            ok: true,
            hold: { id: r.reservationId, userId: req.userId },
            ...(r.routePermille === undefined
              ? {}
              : { routePermille: r.routePermille, potPermille: r.potPermille ?? null }),
          }
        : { ok: false, denied: r.denied };
    },
    async settle(hold, actualMicros) {
      const args = { reservationId: hold.id, actualMicros, shared: hold.userId === null };
      if (hold.userId === null)
        await sharedTx(data, 'settle shared budget hold', (tx) => settleBudget(tx, args));
      else await data.withUserTx(hold.userId, (tx) => settleBudget(tx, args));
    },
    async release(hold) {
      const args = { reservationId: hold.id, shared: hold.userId === null };
      if (hold.userId === null)
        await sharedTx(data, 'release shared budget hold', (tx) => releaseBudget(tx, args));
      else await data.withUserTx(hold.userId, (tx) => releaseBudget(tx, args));
    },
  };
}

/** Shared entries live 7 days unless set otherwise; the table's own retention is 30 days. */
export const SHARED_CACHE_TTL_SECONDS = 7 * 86_400;

/**
 * A response cache shared by every process for `shared:` keys (all-S0 routes only, so no S2 or
 * S3 value can reach it). Per-user keys never leave the process: they go to `perUser` (an
 * in-process LRU), or are not cached at all when it is absent.
 */
export function createDbSharedCache(
  data: DataAccess,
  opts: { readonly perUser?: ResponseCache; readonly ttlSeconds?: number } = {},
): ResponseCache {
  const ttlSeconds = opts.ttlSeconds ?? SHARED_CACHE_TTL_SECONDS;
  const isShared = (key: string) => key.startsWith('shared:');
  return {
    get(key) {
      if (!isShared(key)) return opts.perUser?.get(key) ?? Promise.resolve(undefined);
      return data.withGlobalReadTx((tx) => getSharedCacheEntry(tx, key));
    },
    async set(key, value, meta) {
      if (!isShared(key)) {
        await opts.perUser?.set(key, value);
        return;
      }
      const route = meta?.route ?? 'unknown';
      await sharedTx(data, 'store shared model response', (tx) =>
        putSharedCacheEntry(tx, { key, route, value, ttlSeconds }),
      );
    },
  };
}
