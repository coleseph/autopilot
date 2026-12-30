/**
 * The crawl's clock and host holds (T-950 §D3, §D4), kept apart from discovery.ts for its length.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** Why a board, or a whole host, is paused until a person or time lifts it (T-950 §D5). */
export type PauseReason = 'robots_disallowed' | 'bot_check';

/** `$now` of one statement: the injected time, or the database's own `now()` when there is none. */
export const clockAt = (now: Date | null | undefined) =>
  sql`coalesce(${now?.toISOString() ?? null}::timestamptz, now())`;

/** Why a host is held (T-950 §D4): the claim skips every board on it until `until`. */
export interface HostHold {
  readonly hostKey: string;
  readonly until: Date;
  readonly reason: 'budget_paused' | 'hourly_cap' | PauseReason;
  readonly setBy: string;
  readonly now?: Date | null | undefined;
}

/** Writes or extends a hold: the later of the old and new end wins. Never shortens one. */
export async function holdHost(tx: Tx, hold: HostHold): Promise<void> {
  await tx.execute(sql`INSERT INTO crawl_host_holds (host_key, until, reason, set_by, set_at)
    VALUES (${hold.hostKey}, ${hold.until.toISOString()}, ${hold.reason}, ${hold.setBy},
            ${clockAt(hold.now)})
    ON CONFLICT (host_key) DO UPDATE SET
      reason = CASE WHEN EXCLUDED.until >= crawl_host_holds.until THEN EXCLUDED.reason
                    ELSE crawl_host_holds.reason END,
      set_by = CASE WHEN EXCLUDED.until >= crawl_host_holds.until THEN EXCLUDED.set_by
                    ELSE crawl_host_holds.set_by END,
      set_at = EXCLUDED.set_at,
      until = greatest(crawl_host_holds.until, EXCLUDED.until)`);
}
