/**
 * Visitors without an account leave after 24 idle hours (T-863 D4, AC 4). The key store has dropped the
 * key by then, so nobody can read the rows this deletes. Files go first: a failed delete leaves the
 * row, and the next run (15 minutes later) tries again. Idempotent.
 */
import { dropGuests, listGuestsToDrop, type DataAccess, type SystemScope } from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import type { GuestFiles } from './object-eraser.js';

type GuestScope = Extract<SystemScope, 'guest_sweep' | 'guest_restore'>;

const BATCH = 500;

export interface GuestSweepSummary {
  readonly deleted: number;
  /** Visitors whose file delete failed; they stay for the next run. */
  readonly failed: number;
}

async function dropVisible(
  data: DataAccess,
  scope: GuestScope,
  eraseFiles: (guestId: string) => Promise<unknown>,
  batchSize: number,
): Promise<GuestSweepSummary> {
  const request = { scope, trace: currentOrigin() } as const;
  const failed = new Set<string>();
  let deleted = 0;
  for (;;) {
    const listed = await data.withSystemTx({ ...request, reason: 'list idle visitors' }, (tx) =>
      listGuestsToDrop(tx, batchSize + failed.size),
    );
    const due = listed.filter((g) => !failed.has(g.id));
    if (due.length === 0) return { deleted, failed: failed.size };
    const gone: string[] = [];
    for (const guest of due) {
      try {
        if (guest.fileId !== null) await eraseFiles(guest.id);
        gone.push(guest.id);
      } catch {
        failed.add(guest.id);
      }
    }
    const n = await data.withSystemTx({ ...request, reason: 'delete idle visitors' }, (tx) =>
      dropGuests(tx, gone),
    );
    deleted += n;
    if (n > 0)
      // A number and nothing else: no guest id leaves the table.
      await data.withSystemTx({ ...request, reason: 'visitor sweep audit' }, (tx) =>
        writeAudit(tx, {
          userId: null,
          actor: `system:${scope}`,
          action: 'data.delete',
          target: { type: 'system_scope', id: `guest_starts:${String(n)}` },
          reason: 'retention',
        }),
      );
  }
}

/** Throws when a file could not be deleted, so that the scheduler records the run as failed. */
export async function runGuestSweep(deps: {
  readonly data: DataAccess;
  readonly files: Pick<GuestFiles, 'erase'>;
  readonly batchSize?: number;
}): Promise<GuestSweepSummary> {
  const summary = await dropVisible(
    deps.data,
    'guest_sweep',
    (id) => deps.files.erase(id),
    deps.batchSize ?? BATCH,
  );
  if (summary.failed > 0)
    throw new Error(`files of ${String(summary.failed)} idle visitors could not be deleted`);
  return summary;
}

/** After a restore (D10): every row. The files are dropped all at once by the caller. */
export async function dropAllGuests(data: DataAccess): Promise<number> {
  return (await dropVisible(data, 'guest_restore', () => Promise.resolve(), BATCH)).deleted;
}
