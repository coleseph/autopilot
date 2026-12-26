/**
 * The weekly terms watcher's database calls (T-953 part 2b, docs/design/T-953.md D5). The caller
 * opens the transaction in the `terms_watch` system scope. Each call is one SECURITY DEFINER function
 * that validates its input; none of them can read or change a register entry, a confirmation or a grant.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export type TermsTaskKind = 'changed' | 'unreachable' | 'reread_due';

export interface TermsPageState {
  /** Hash of the newest good fetch, or null when the page has never been fetched. */
  readonly lastHash: string | null;
  /** Failed fetches in a row among the newest three, newest first. */
  readonly failuresInARow: number;
}

export async function termsWatchLast(tx: Tx, url: string): Promise<TermsPageState> {
  const res = await tx.execute<{ last_hash: string | null; failures_in_a_row: number }>(
    sql`select * from terms_watch_last(${url})`,
  );
  const r = res.rows[0];
  return { lastHash: r?.last_hash ?? null, failuresInARow: r?.failures_in_a_row ?? 0 };
}

export interface TermsFetchRecord {
  readonly url: string;
  readonly httpStatus: number | null;
  /** Both null for a failed fetch. */
  readonly textHash: string | null;
  readonly text: string | null;
  readonly fetchedAt: Date;
}

export async function termsWatchRecord(tx: Tx, r: TermsFetchRecord): Promise<void> {
  await tx.execute(
    sql`select terms_watch_record(${r.url}, ${r.httpStatus}::integer, ${r.textHash}, ${r.text}, ${r.fetchedAt.toISOString()}::timestamptz)`,
  );
}

export interface TermsTaskDraft {
  readonly url: string;
  readonly kind: TermsTaskKind;
  /** Register entries the page belongs to: `system` or `system/employer`. */
  readonly entries: readonly string[];
  readonly oldHash: string | null;
  readonly newHash: string | null;
  readonly openedAt: Date;
}

export interface OverdueTermsTask {
  readonly url: string;
  readonly kind: TermsTaskKind;
  readonly openedAt: Date;
}

/** Open review tasks older than `days` days at `now`, oldest first, at most 100. */
export async function termsWatchOverdue(
  tx: Tx,
  now: Date,
  days: number,
): Promise<OverdueTermsTask[]> {
  const res = await tx.execute<{ url: string; kind: TermsTaskKind; opened_at: Date | string }>(
    sql`select * from terms_watch_overdue(${now.toISOString()}::timestamptz, ${days}::integer)`,
  );
  return res.rows.map((r) => ({ url: r.url, kind: r.kind, openedAt: new Date(r.opened_at) }));
}

/**
 * True when a task was opened; false when one for this page and kind is already open. A second change
 * while a `changed` task is open moves that task's `new_hash` to the newest text and returns false.
 */
export async function termsWatchOpenTask(tx: Tx, t: TermsTaskDraft): Promise<boolean> {
  const entries = sql.join(
    t.entries.map((e) => sql`${e}`),
    sql`, `,
  );
  const res = await tx.execute<{ opened: boolean }>(
    sql`select terms_watch_open_task(${t.url}, ${t.kind}, array[${entries}]::text[], ${t.oldHash}, ${t.newHash}, ${t.openedAt.toISOString()}::timestamptz) as opened`,
  );
  return res.rows[0]?.opened === true;
}
