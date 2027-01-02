/**
 * T-1021: taking back "I sent it myself" for an application that was in needs_you. The mark closed
 * its open items in its own transaction (`resolved_at` is that event's time, both from the database
 * clock), so the undo reopens exactly those. Items closed earlier, or by anyone else, stay closed.
 * A separate file so applications.ts and self-sent.ts need not import each other.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** The reasons of a send that can be undone: the extension saw it, or the person said so. */
export const undoable = (reason: string | null): boolean =>
  reason === 'extension_observed' || reason === 'user_reported';

/** Undone from auto_ready, a mark comes back as One-tap review, never as a send by itself. */
export const wasAuto = (event: string, undoTo: string | undefined): boolean =>
  event === 'undo_observed_submit' && undoTo === 'auto_ready';

export async function reopenMarkedItems(
  tx: Tx,
  applicationId: string,
  result: { readonly event: string; readonly to: string },
): Promise<void> {
  if (result.event !== 'undo_observed_submit' || result.to !== 'needs_you') return;
  await tx.execute(sql`
    UPDATE needs_you_items SET resolved_at = NULL, resolution_kind = NULL
     WHERE application_id = ${applicationId} AND resolution_kind = 'withdrawn'
       AND resolved_at = (SELECT max(e.created_at) FROM application_events e
                           WHERE e.application_id = ${applicationId}
                             AND e.event = 'mark_submitted_manually'
                             AND e.reason = 'user_reported')`);
}
