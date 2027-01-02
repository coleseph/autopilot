/**
 * The source finder's weekly figures (T-971 D6). Call inside withSystemTx(scope 'discovery').
 * Everything here is a count over `source_candidates`, `company_boards` and `source_finder_runs`:
 * no address, company or user leaves this file.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface FinderBudgetUse {
  readonly runs: number;
  readonly requests: number;
  readonly bytes: number;
  /** The most one run used, to hold against the per-run limits. */
  readonly maxRequests: number;
  readonly maxBytes: number;
}

export interface WeeklyFigures {
  /** The Monday (UTC) the week starts, as YYYY-MM-DD. */
  readonly weekStart: string;
  /** Sources accepted in the week, by finder. */
  readonly added: Readonly<Record<string, number>>;
  /** Sources turned down in the week, by finder and reason. */
  readonly rejected: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly duplicates: number;
  /** Accepted as the new home of a retired or failing board. */
  readonly moved: number;
  /** Boards accepted in the 90 days before the week's end, and how many are retired or failing. */
  readonly dead: Readonly<Record<string, { readonly accepted: number; readonly dead: number }>>;
  readonly budget: Readonly<Record<string, FinderBudgetUse>>;
}

const DEAD_WINDOW_DAYS = 90;
const FAILING_AFTER = 3;

/** The Monday 00:00 UTC of the last week that is over at `now`. */
export function lastFullWeekStart(now: Date): Date {
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const sinceMonday = (now.getUTCDay() + 6) % 7;
  return new Date(day - (sinceMonday + 7) * 86_400_000);
}

const ymd = (d: Date): string => d.toISOString().slice(0, 10);

type Decided = Pick<WeeklyFigures, 'added' | 'rejected' | 'duplicates' | 'moved'>;

/** What the checker decided in the week: accepted, rejected by reason, duplicates and moves. */
async function decidedInWeek(tx: Tx, from: string, to: string): Promise<Decided> {
  const decided = await tx.execute<{
    finder: string;
    status: string;
    reason: string | null;
    moved: number;
    n: number;
  }>(sql`
    SELECT finder, status, CASE WHEN status = 'rejected' THEN reason END AS reason,
           count(*) FILTER (WHERE moved_from_board_id IS NOT NULL)::int AS moved, count(*)::int AS n
      FROM source_candidates
     WHERE status <> 'proposed' AND decided_at >= ${from}::timestamptz AND decided_at < ${to}::timestamptz
     GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`);
  const added: Record<string, number> = {};
  const rejected: Record<string, Record<string, number>> = {};
  let duplicates = 0;
  let moved = 0;
  for (const row of decided.rows) {
    if (row.status === 'accepted') {
      added[row.finder] = (added[row.finder] ?? 0) + row.n;
      moved += row.moved;
    } else if (row.status === 'duplicate') duplicates += row.n;
    else {
      const byReason = (rejected[row.finder] ??= {});
      const reason = row.reason ?? 'unknown';
      byReason[reason] = (byReason[reason] ?? 0) + row.n;
    }
  }
  return { added, rejected, duplicates, moved };
}

export async function computeWeeklyFigures(tx: Tx, weekStart: Date): Promise<WeeklyFigures> {
  const from = weekStart.toISOString();
  const to = new Date(weekStart.getTime() + 7 * 86_400_000).toISOString();
  const decided = await decidedInWeek(tx, from, to);
  const deadRows = await tx.execute<{ finder: string; accepted: number; dead: number }>(sql`
    SELECT c.finder, count(*)::int AS accepted,
           count(*) FILTER (WHERE b.retired_at IS NOT NULL
             OR (b.health IN ('gone', 'degraded', 'failing') AND b.failure_count >= ${FAILING_AFTER}))::int AS dead
      FROM source_candidates c JOIN company_boards b ON b.id = c.board_id
     WHERE c.status = 'accepted' AND c.decided_at < ${to}::timestamptz
       AND c.decided_at >= ${to}::timestamptz - make_interval(days => ${DEAD_WINDOW_DAYS})
     GROUP BY 1 ORDER BY 1`);
  const runs = await tx.execute<{
    finder: string;
    runs: number;
    requests: string;
    bytes: string;
    max_requests: number;
    max_bytes: string;
  }>(sql`
    SELECT finder, count(*)::int AS runs, coalesce(sum(requests), 0)::text AS requests,
           coalesce(sum(bytes), 0)::text AS bytes, coalesce(max(requests), 0)::int AS max_requests,
           coalesce(max(bytes), 0)::text AS max_bytes
      FROM source_finder_runs
     WHERE started_at >= ${from}::timestamptz AND started_at < ${to}::timestamptz
     GROUP BY 1 ORDER BY 1`);
  return {
    weekStart: ymd(weekStart),
    ...decided,
    dead: Object.fromEntries(
      deadRows.rows.map((r) => [r.finder, { accepted: r.accepted, dead: r.dead }]),
    ),
    budget: Object.fromEntries(
      runs.rows.map((r) => [
        r.finder,
        {
          runs: r.runs,
          requests: Number(r.requests),
          bytes: Number(r.bytes),
          maxRequests: r.max_requests,
          maxBytes: Number(r.max_bytes),
        },
      ]),
    ),
  };
}

/** Stores the week's figures; running the report again for the same week replaces them. */
export async function saveWeeklyFigures(tx: Tx, figures: WeeklyFigures): Promise<void> {
  await tx.execute(sql`
    INSERT INTO source_finder_reports (week_start, figures)
    VALUES (${figures.weekStart}::date, ${JSON.stringify(figures)}::jsonb)
    ON CONFLICT (week_start) DO UPDATE SET figures = EXCLUDED.figures, created_at = now()`);
}

/** The stored figures of one week, or null when that week has no report. */
export async function weeklyFiguresOf(tx: Tx, weekStart: Date): Promise<WeeklyFigures | null> {
  const r = await tx.execute<{ figures: WeeklyFigures }>(sql`
    SELECT figures FROM source_finder_reports WHERE week_start = ${ymd(weekStart)}::date`);
  return r.rows[0]?.figures ?? null;
}
