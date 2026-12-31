/**
 * Tests only (T-832): lets a throwaway database read a simulated clock. Most statements of the
 * crawler take the time as a parameter (T-950 D3), but the closing rule, the steps after the crawl
 * and every column default call `now()`. A rehearsal that runs eight simulated days in an hour
 * needs those to follow the simulation too, or no removed posting would ever wait its six hours.
 *
 * How: a schema `simclock` with its own `now()` is put before `pg_catalog` (and after `public`, where tables are made) on the database's
 * search path, before the migrations run. Every unqualified `now()` then resolves to it, in
 * statements and in column defaults. It returns the time the transaction was given by
 * `onDatabaseClock`, and the real time when none was given.
 *
 * What still reads the real clock: functions that pin their own search path (every SECURITY
 * DEFINER function does), `clock_timestamp()` and `CURRENT_TIMESTAMP`. `realClockCalls` names the
 * ones a run really called, and the rehearsal's test holds the list a person has read.
 */
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { DataAccess } from '../access.js';
import type { Tx } from '../tx.js';

/** Run once on an empty database that `createTestDatabase` made, before `runMigrations`. */
export async function installDatabaseClock(admin: pg.ClientBase, database: string): Promise<void> {
  // Never a database of ours with data in it: only a fresh throwaway one gets a second clock.
  if (!/^autopilot_t_[0-9a-f]{16}$/.test(database))
    throw new Error('the database clock is for throwaway test databases only');
  const here = await admin.query<{ name: string; tables: number }>(
    `SELECT current_database() AS name,
            (SELECT count(*)::int FROM pg_tables
              WHERE schemaname NOT IN ('pg_catalog', 'information_schema')) AS tables`,
  );
  if (here.rows[0]?.name !== database || here.rows[0].tables !== 0)
    throw new Error('the database clock must be installed on the empty database itself');
  await admin.query('CREATE SCHEMA simclock');
  // STABLE, like pg_catalog.now(), so the planner treats both the same way.
  await admin.query(
    `CREATE FUNCTION simclock.now() RETURNS timestamptz LANGUAGE sql STABLE PARALLEL SAFE AS $$
       SELECT coalesce(
         'epoch'::timestamptz
           + nullif(current_setting('simclock.now_us', true), '')::bigint * interval '1 microsecond',
         pg_catalog.now()) $$`,
  );
  await admin.query('GRANT USAGE ON SCHEMA simclock TO PUBLIC');
  await admin.query(
    `ALTER DATABASE ${database} SET search_path = "$user", public, simclock, pg_catalog`,
  );
  // Counts calls of every function, so a run can say which of the real-clock ones it used.
  await admin.query(`ALTER DATABASE ${database} SET track_functions = 'all'`);
}

export interface RealClockCall {
  readonly name: string;
  readonly calls: number;
}

/**
 * The functions that still read the real clock and were called in this database: those that pin
 * a search path of their own and call `now()`, and any that call a clock the search path cannot
 * replace. A caller compares the names with a list a person has read (T-832 review, condition 3):
 * one that only stores the time is harmless, one that compares it decides by the wrong clock.
 * Call it after the connections that did the work are closed, when their counts are written.
 */
export async function realClockCalls(pool: pg.Pool): Promise<RealClockCall[]> {
  const res = await pool.query<RealClockCall>(
    `SELECT p.proname AS name, sum(s.calls)::int AS calls
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       JOIN pg_stat_user_functions s ON s.funcid = p.oid
      WHERE n.nspname = 'public' AND s.calls > 0
        AND (p.prosrc ~* '(clock_timestamp|statement_timestamp|transaction_timestamp|current_timestamp|current_date|current_time|localtime)'
             OR (p.prosrc ~* 'now[(][)]'
                 AND EXISTS (SELECT 1 FROM unnest(p.proconfig) c
                              WHERE c LIKE 'search_path=%' AND c NOT LIKE '%simclock%')))
      GROUP BY p.proname ORDER BY p.proname`,
  );
  return res.rows;
}

/**
 * Hands out the time of each transaction, in microseconds. The simulated clock stands still while
 * work runs, so many transactions begin in the same simulated instant. Each gets a microsecond of
 * its own, later than every one before it, as on a real clock: no two share a `now()`, and a row
 * written by a later transaction always carries a later time.
 */
export function transactionTimes(nowMs: () => number): () => bigint {
  let last = 0n;
  return () => {
    const at = BigInt(Math.floor(nowMs())) * 1000n;
    last = at > last ? at : last + 1n;
    return last;
  };
}

/**
 * A facade whose transactions read the given time as the database's `now()`. Facades that share
 * a database share one `times`.
 */
export function onDatabaseClock<D extends DataAccess>(data: D, times: () => bigint): D {
  const set = (tx: Tx): Promise<unknown> =>
    tx.execute(sql`SELECT set_config('simclock.now_us', ${times().toString()}, true)`);
  return {
    ...data,
    withUserTx: (userId, fn) => data.withUserTx(userId, async (tx) => (await set(tx), fn(tx))),
    withSystemTx: (request, fn) =>
      data.withSystemTx(request, async (tx) => (await set(tx), fn(tx))),
    withSystemTxIfAny: (request, fn, count) =>
      data.withSystemTxIfAny(request, async (tx) => (await set(tx), fn(tx)), count),
  };
}
