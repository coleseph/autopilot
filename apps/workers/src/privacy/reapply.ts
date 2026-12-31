/**
 * Post-restore deletion re-apply (T-210 design 3.5, docs/runbooks/restore.md). A database restore
 * from a snapshot taken before an account deletion brings the account back, wrapped DEK included,
 * and the restored `deletion_requests` row still says `scheduled` or `running`. So the restored
 * database alone cannot say who must be gone. This script unions three sources:
 *
 *   1. the deletion ledger (S3, Object Lock, written at completion; the primary source),
 *   2. `deletion_requests` rows that are `completed` in the restored database,
 *   3. optionally, `completed` rows in another database (the pre-restore primary, if it survives).
 *
 * Every listed user still present is deleted again (shred the key, then delete the users row; the
 * FK cascade removes the rest) and their open requests are closed as `completed`. Requests left
 * `running` by the snapshot whose user is in no source are put back to `scheduled`, so the
 * scheduler re-runs the whole workflow (hooks cancel Auto, sessions and external accounts again).
 * Idempotent: users that are already gone are skipped.
 *
 * First of all it drops every visitor without an account (T-863 D10), rows and files: their keys were
 * never in the database, so what the restore brought back is of no use to anybody.
 */
import type { UserKeyring } from '@autopilot/crypto';
import { auditEvents, deletionRequests, users, type DataAccess } from '@autopilot/db';
import { and, eq, inArray } from 'drizzle-orm';
import { dropAllGuests } from './guest-sweep.js';
import type { DeletionLedgerReader } from './ledger.js';
import type { GuestFiles } from './object-eraser.js';

import { currentOrigin } from '@autopilot/observability';
export interface ReapplyDeps {
  readonly data: DataAccess;
  readonly keyring: Pick<UserKeyring, 'shred'>;
  /** The deletion ledger. Required in production runs (the CLI refuses to run without it). */
  readonly ledger?: DeletionLedgerReader | undefined;
  /** Another database whose completed deletions also count (e.g. the pre-restore primary). */
  readonly sourceData?: DataAccess | undefined;
  /** Visitors' files. Required in production runs, like the ledger. */
  readonly guestFiles?: Pick<GuestFiles, 'eraseAll'> | undefined;
}

export interface ReapplyResult {
  /** Distinct users whose deletion is recorded in any source. */
  readonly checked: number;
  /** Users found again after the restore and deleted again. */
  readonly redeleted: readonly string[];
  /** Requests the snapshot caught mid-run, put back to `scheduled` for the workflow to re-run. */
  readonly rescheduled: readonly string[];
  /** Visitors without an account, and object versions of theirs, that were dropped. */
  readonly guests: { readonly rows: number; readonly files: number };
  /** How many users each source listed (the union is `checked`). */
  readonly sources: { readonly ledger: number; readonly restored: number; readonly source: number };
}

const trace = () => currentOrigin();

/** User ids of every completed deletion (cross-user list: the deletion_scheduler scope only). */
export async function completedDeletionUserIds(data: DataAccess): Promise<string[]> {
  const rows = await data.withSystemTx(
    { scope: 'deletion_scheduler', reason: 'list completed deletions', trace: trace() },
    (tx) =>
      tx
        .selectDistinct({ userId: deletionRequests.userId })
        .from(deletionRequests)
        .where(eq(deletionRequests.status, 'completed')),
  );
  return rows.flatMap((r) => (r.userId === null ? [] : [r.userId]));
}

/** True when Postgres refused the scope's audit row because the subject user does not exist. */
function isMissingUser(err: unknown): boolean {
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    const pg = e as { code?: string; constraint?: string };
    if (pg.code === '23503' && pg.constraint === 'audit_events_user_id_users_id_fk') return true;
  }
  return false;
}

/**
 * A user-subject scope records its use in audit_events with the subject's user id, so opening one
 * for a user that is gone fails on that foreign key: that failure is the "already deleted" answer.
 * (`users` has no policy for the cross-user deletion_scheduler scope, so it cannot be asked there.)
 */
async function stillPresent(data: DataAccess, userId: string): Promise<boolean> {
  try {
    const rows = await data.withSystemTx(
      { scope: 'account_deletion', userId, reason: 'post-restore check', trace: trace() },
      (tx) => tx.select({ id: users.id }).from(users).where(eq(users.id, userId)),
    );
    return rows.length > 0;
  } catch (err) {
    if (isMissingUser(err)) return false;
    throw err;
  }
}

interface Known {
  /** From the ledger: the request and time to record if the restored database lacks them. */
  requestId?: string;
  completedAt?: Date;
}

async function redelete(deps: ReapplyDeps, userId: string, known: Known): Promise<void> {
  await deps.keyring.shred(userId);
  const completedAt = known.completedAt ?? new Date();
  await deps.data.withSystemTx(
    {
      scope: 'account_deletion',
      userId,
      reason: 're-apply deletion after restore',
      trace: trace(),
    },
    async (tx) => {
      // Close what the snapshot left open, so the scheduler never retries a deleted account.
      await tx
        .update(deletionRequests)
        .set({ status: 'completed', completedAt })
        .where(
          and(
            eq(deletionRequests.userId, userId),
            inArray(deletionRequests.status, ['scheduled', 'running', 'failed']),
          ),
        );
      // Keep the 3-year proof row even when the request postdates the snapshot.
      if (known.requestId !== undefined) {
        await tx
          .insert(deletionRequests)
          .values({
            id: known.requestId,
            userId,
            status: 'completed',
            completedAt,
            proof: { reappliedAfterRestore: true },
          })
          .onConflictDoNothing({ target: deletionRequests.id });
      }
      await tx.insert(auditEvents).values({
        userId: null,
        actor: 'system:account_deletion',
        action: 'data.delete',
        targetType: 'user',
        targetId: userId,
        reason: 'policy',
        traceId: currentOrigin().traceId,
      });
      await tx.delete(users).where(eq(users.id, userId));
    },
  );
}

/** Requests the snapshot caught `running`, back to `scheduled`; returns their ids. */
async function rescheduleRunning(data: DataAccess): Promise<string[]> {
  const rows = await data.withSystemTx(
    { scope: 'deletion_scheduler', reason: 're-run deletions cut by restore', trace: trace() },
    (tx) =>
      tx
        .update(deletionRequests)
        .set({ status: 'scheduled' })
        .where(eq(deletionRequests.status, 'running'))
        .returning({ id: deletionRequests.id }),
  );
  return rows.map((r) => r.id);
}

export async function reapplyCompletedDeletions(deps: ReapplyDeps): Promise<ReapplyResult> {
  const guests = {
    rows: await dropAllGuests(deps.data),
    files: (await deps.guestFiles?.eraseAll()) ?? 0,
  };
  const ledgerEntries = (await deps.ledger?.list()) ?? [];
  const restored = await completedDeletionUserIds(deps.data);
  const source =
    deps.sourceData === undefined ? [] : await completedDeletionUserIds(deps.sourceData);

  const all = new Map<string, Known>();
  for (const id of [...restored, ...source]) all.set(id, {});
  for (const e of ledgerEntries)
    all.set(e.userId, { requestId: e.requestId, completedAt: new Date(e.completedAt) });

  const redeleted: string[] = [];
  for (const [userId, known] of all) {
    if (!(await stillPresent(deps.data, userId))) continue;
    await redelete(deps, userId, known);
    redeleted.push(userId);
  }
  // After the re-deletions: anything still `running` belongs to a user no source lists.
  const rescheduled = await rescheduleRunning(deps.data);
  return {
    checked: all.size,
    redeleted,
    rescheduled,
    guests,
    sources: {
      ledger: new Set(ledgerEntries.map((e) => e.userId)).size,
      restored: restored.length,
      source: source.length,
    },
  };
}
