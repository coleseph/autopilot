/**
 * The staged first load of the job database (T-834, `pnpm ops:bootstrap-jobs`). Boards that came
 * from the company directory are held with `due_at = 'infinity'` (no claim ever reads that as due),
 * then released a stage at a time; every number the tool shows, and the decision to go on, comes
 * from the boards' own crawl columns (the T-828 ledger), so a killed run resumes from the database
 * and never seeds twice. Runs in the `discovery` system scope.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

const n = (v: string | null | undefined): number => Number(v ?? 0);

/** Directory boards never looked at and not yet held are held. Returns how many. */
export async function holdNewDirectoryBoards(tx: Tx): Promise<number> {
  const r = await tx.execute(sql`
    UPDATE company_boards SET due_at = 'infinity'
     WHERE discovered_via = 'directory' AND retired_at IS NULL
       AND last_checked_at IS NULL AND due_at IS NULL`);
  return r.rowCount ?? 0;
}

/** Releases up to `count` held boards, oldest id first, to be crawled now. Returns how many. */
export async function releaseHeldBoards(tx: Tx, count: number, now: Date): Promise<number> {
  const r = await tx.execute(sql`
    UPDATE company_boards SET due_at = ${now.toISOString()}::timestamptz
     WHERE id IN (SELECT id FROM company_boards WHERE due_at = 'infinity' AND retired_at IS NULL
                   ORDER BY id LIMIT ${count} FOR UPDATE SKIP LOCKED)`);
  return r.rowCount ?? 0;
}

export interface RolloutState {
  /** Directory boards still held back. */
  readonly held: number;
  /** Released boards (held once, held no longer). */
  readonly released: number;
  /** Released boards a worker has looked at. */
  readonly checked: number;
  /** Of those, the last look failed (failing_since is set). */
  readonly failing: number;
  /** Of those, paused by a bot check, a robots.txt refusal or withdrawn terms. */
  readonly paused: number;
  /** Hosts under a hold now (a budget was passed). */
  readonly hostHolds: number;
  /** Open jobs the released boards listed. */
  readonly jobs: number;
  /** Failing boards by reason code. */
  readonly reasons: Readonly<Record<string, number>>;
  /** Looked-at and failing boards of each hiring system: one bad connector shows here. */
  readonly bySystem: readonly {
    readonly ats: string;
    readonly checked: number;
    readonly failing: number;
  }[];
}

/** The ledger's view of the directory boards' rollout. */
export async function rolloutState(tx: Tx, now: Date): Promise<RolloutState> {
  const at = now.toISOString();
  const b = await tx.execute<Record<string, string>>(sql`
    SELECT count(*) FILTER (WHERE due_at = 'infinity')::text AS held,
           count(*) FILTER (WHERE due_at IS DISTINCT FROM 'infinity'
                              AND (due_at IS NOT NULL OR last_checked_at IS NOT NULL))::text AS released,
           count(*) FILTER (WHERE last_checked_at IS NOT NULL)::text AS checked,
           count(*) FILTER (WHERE last_checked_at IS NOT NULL AND failing_since IS NOT NULL)::text AS failing,
           count(*) FILTER (WHERE paused_until IS NOT NULL AND paused_until > ${at}::timestamptz)::text AS paused
      FROM company_boards WHERE discovered_via = 'directory' AND retired_at IS NULL`);
  const h = await tx.execute<{ n: string }>(
    sql`SELECT count(*)::text AS n FROM crawl_host_holds WHERE until > ${at}::timestamptz`,
  );
  const j = await tx.execute<{ n: string }>(sql`
    SELECT count(*)::text AS n FROM jobs j JOIN company_boards b ON b.id = j.board_id
     WHERE b.discovered_via = 'directory' AND j.closed_at IS NULL`);
  const why = await tx.execute<{ reason: string; n: string }>(sql`
    SELECT coalesce(fail_reason, 'unknown') AS reason, count(*)::text AS n FROM company_boards
     WHERE discovered_via = 'directory' AND retired_at IS NULL AND failing_since IS NOT NULL
     GROUP BY 1`);
  const sys = await tx.execute<{ ats: string; checked: string; failing: string }>(sql`
    SELECT ats, count(*)::text AS checked, count(*) FILTER (WHERE failing_since IS NOT NULL)::text AS failing
      FROM company_boards WHERE discovered_via = 'directory' AND retired_at IS NULL
       AND last_checked_at IS NOT NULL GROUP BY ats ORDER BY ats`);
  const row = b.rows[0] ?? {};
  return {
    held: n(row['held']),
    released: n(row['released']),
    checked: n(row['checked']),
    failing: n(row['failing']),
    paused: n(row['paused']),
    hostHolds: n(h.rows[0]?.n),
    jobs: n(j.rows[0]?.n),
    reasons: Object.fromEntries(why.rows.map((r) => [r.reason, n(r.n)])),
    bySystem: sys.rows.map((r) => ({ ats: r.ats, checked: n(r.checked), failing: n(r.failing) })),
  };
}
