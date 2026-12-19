/**
 * Post-restore deletion re-apply (T-210 design 3.5, docs/runbooks/restore.md). A database restore
 * from a snapshot taken before an account deletion brings the account back, wrapped DEK included.
 * Before the restored database takes traffic, this re-deletes every user whose deletion request
 * is `completed`: shred the key, then delete the users row (the FK cascade removes the rest).
 * Idempotent: users that are already gone are skipped.
 */
import type { UserKeyring } from '@autopilot/crypto';
import { auditEvents, deletionRequests, users, type DataAccess } from '@autopilot/db';
import { currentTraceId } from '@autopilot/observability';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

export interface ReapplyDeps {
  readonly data: DataAccess;
  readonly keyring: Pick<UserKeyring, 'shred'>;
}

export interface ReapplyResult {
  /** Completed deletion requests checked. */
  readonly checked: number;
  /** Users found again after the restore and deleted again. */
  readonly redeleted: readonly string[];
}

const traceId = () => currentTraceId() ?? randomUUID();

/** User ids of every completed deletion (cross-user list: the deletion_scheduler scope only). */
export async function completedDeletionUserIds(data: DataAccess): Promise<string[]> {
  const rows = await data.withSystemTx(
    { scope: 'deletion_scheduler', reason: 'list completed deletions', traceId: traceId() },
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
 */
async function stillPresent(data: DataAccess, userId: string): Promise<boolean> {
  try {
    const rows = await data.withSystemTx(
      { scope: 'account_deletion', userId, reason: 'post-restore check', traceId: traceId() },
      (tx) => tx.select({ id: users.id }).from(users).where(eq(users.id, userId)),
    );
    return rows.length > 0;
  } catch (err) {
    if (isMissingUser(err)) return false;
    throw err;
  }
}

export async function reapplyCompletedDeletions(deps: ReapplyDeps): Promise<ReapplyResult> {
  const ids = await completedDeletionUserIds(deps.data);
  const redeleted: string[] = [];
  for (const userId of ids) {
    if (!(await stillPresent(deps.data, userId))) continue;
    await deps.keyring.shred(userId);
    await deps.data.withSystemTx(
      {
        scope: 'account_deletion',
        userId,
        reason: 're-apply deletion after restore',
        traceId: traceId(),
      },
      async (tx) => {
        await tx.insert(auditEvents).values({
          userId: null,
          actor: 'system:account_deletion',
          action: 'data.delete',
          targetType: 'user',
          targetId: userId,
          reason: 'policy',
          traceId: currentTraceId() ?? null,
        });
        await tx.delete(users).where(eq(users.id, userId));
      },
    );
    redeleted.push(userId);
  }
  return { checked: ids.length, redeleted };
}
