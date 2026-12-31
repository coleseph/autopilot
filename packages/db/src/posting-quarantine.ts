/**
 * Postings set aside (T-822): a board's list names them, but they could not be read. Call
 * `recordQuarantine` in the listing's own transaction (fenced on the board's lease), before the
 * closure check. The table holds a reason code and a field path only, never posting text.
 */
import { sql } from 'drizzle-orm';
import { markListedPresent } from './job-closure.js';
import { textArray } from './sql-arrays.js';
import type { Tx } from './tx.js';

export type QuarantineReason =
  'entry_unreadable' | 'normalize_failed' | 'record_invalid' | 'no_link';

export interface QuarantineEntry {
  readonly externalId: string;
  readonly reason: QuarantineReason;
  /** A field path of our own schemas: letters, digits, dot, dash and underscore, at most 200. */
  readonly path: string;
}

/** Anything that is not a plain field path is stored as no path at all. */
const storablePath = (path: string): string => (/^[A-Za-z0-9_.-]{0,200}$/u.test(path) ? path : '');

export interface QuarantineWrite {
  readonly boardId: string;
  readonly sourceId: string;
  /** The postings of this source the listing names but that could not be read. */
  readonly aside: readonly QuarantineEntry[];
  /** The postings of this source the listing stored or saw unchanged: they read again. */
  readonly readIds: readonly string[];
  /** A complete listing also drops rows for postings it no longer names. */
  readonly complete: boolean;
}

/**
 * Brings the board's quarantine rows of one source in line with a listing: a row per posting set
 * aside (its first-seen time is kept), none for a posting that reads again, and, on a complete
 * listing, none for a posting that left. An open job behind a posting set aside is marked present
 * (`markListedPresent`), so the closure check never closes it. Returns the rows now set aside.
 */
export async function recordQuarantine(tx: Tx, w: QuarantineWrite): Promise<number> {
  const byId = new Map(
    w.aside.filter((e) => e.externalId.length <= 200).map((e) => [e.externalId, e]),
  );
  const aside = [...byId.values()];
  const ids = aside.map((e) => e.externalId);
  if (w.complete) {
    await tx.execute(sql`DELETE FROM posting_quarantine
      WHERE board_id = ${w.boardId} AND source_id = ${w.sourceId}
        AND NOT (external_id = ANY(${textArray(ids)}))`);
  } else if (w.readIds.length > 0) {
    await tx.execute(sql`DELETE FROM posting_quarantine
      WHERE board_id = ${w.boardId} AND source_id = ${w.sourceId}
        AND external_id = ANY(${textArray(w.readIds)})
        AND NOT (external_id = ANY(${textArray(ids)}))`);
  }
  if (aside.length === 0) return 0;
  await tx.execute(sql`
    INSERT INTO posting_quarantine (board_id, source_id, external_id, reason, field_path)
    SELECT ${w.boardId}::uuid, ${w.sourceId}::uuid, a.external_id, a.reason, a.field_path
      FROM unnest(${textArray(ids)}, ${textArray(aside.map((e) => e.reason))},
                  ${textArray(aside.map((e) => storablePath(e.path)))})
           AS a(external_id, reason, field_path)
    ON CONFLICT (board_id, source_id, external_id) DO UPDATE SET
      reason = EXCLUDED.reason, field_path = EXCLUDED.field_path, last_seen_at = now()`);
  await markListedPresent(tx, {
    sourceId: w.sourceId,
    boardId: w.boardId,
    externalIds: ids,
    touch: !w.complete,
  });
  return aside.length;
}
