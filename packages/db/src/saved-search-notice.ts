/**
 * Telling people about new matches (T-963 part 3). An alert is due for a notice once its search's
 * cadence has passed (`instant` at once, `daily` a day after it was found, `weekly` seven days), the
 * search is not paused and chose the channel, and that channel has not been told yet. The first
 * function runs in the `saved_search_match` scope and returns user ids only; the second runs in the
 * one person's own transaction, marks what it counts as told, and the caller queues the notices in
 * the same transaction, so an alert is told once and never lost between the two.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

const CADENCE_DUE = (now: Date) =>
  sql`(s.cadence = 'instant' OR a.found_at <= ${now.toISOString()}::timestamptz
       - CASE s.cadence WHEN 'daily' THEN interval '1 day' ELSE interval '7 days' END)`;

/** People with at least one alert due for an email or a push, at most `limit`, in a stable order. */
export async function usersWithDueAlerts(tx: Tx, now: Date, limit: number): Promise<string[]> {
  const res = await tx.execute<{ user_id: string }>(sql`
    SELECT DISTINCT a.user_id FROM saved_search_alerts a
    JOIN saved_searches s ON s.id = a.search_id
    WHERE NOT s.paused AND ${CADENCE_DUE(now)}
      AND ((s.by_email AND a.emailed_at IS NULL) OR (s.by_push AND a.pushed_at IS NULL))
    ORDER BY a.user_id LIMIT ${limit}`);
  return res.rows.map((r) => r.user_id);
}

export interface DueCounts {
  readonly email: number;
  readonly push: number;
}

/** Marks the person's due alerts as told, per channel, and returns how many of each. */
export async function claimDueAlerts(tx: Tx, userId: string, now: Date): Promise<DueCounts> {
  const at = now.toISOString();
  // One statement updates each alert once (two updates of one row in one statement take only one).
  const res = await tx.execute<{ email: string; push: string }>(sql`
    WITH due AS (
      SELECT a.id, (s.by_email AND a.emailed_at IS NULL) AS tell_email,
             (s.by_push AND a.pushed_at IS NULL) AS tell_push
      FROM saved_search_alerts a JOIN saved_searches s ON s.id = a.search_id
      WHERE a.user_id = ${userId} AND NOT s.paused AND ${CADENCE_DUE(now)}
        AND ((s.by_email AND a.emailed_at IS NULL) OR (s.by_push AND a.pushed_at IS NULL))
      FOR UPDATE OF a),
    told AS (
      UPDATE saved_search_alerts a SET
        emailed_at = CASE WHEN due.tell_email THEN ${at}::timestamptz ELSE a.emailed_at END,
        pushed_at = CASE WHEN due.tell_push THEN ${at}::timestamptz ELSE a.pushed_at END
      FROM due WHERE a.id = due.id RETURNING due.tell_email, due.tell_push)
    SELECT count(*) FILTER (WHERE tell_email)::text AS email,
           count(*) FILTER (WHERE tell_push)::text AS push FROM told`);
  return { email: Number(res.rows[0]?.email ?? 0), push: Number(res.rows[0]?.push ?? 0) };
}
