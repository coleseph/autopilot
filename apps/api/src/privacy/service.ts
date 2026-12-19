import { AppError, type DeletionStatus } from '@autopilot/contracts';
import {
  auditEvents,
  deletionRequests,
  extensionPairings,
  profiles,
  users,
  type DataAccess,
} from '@autopilot/db';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { PrivacyService } from './types';

/** Grace period before the deletion workflow may run (docs/design/T-210.md section 3.1). */
export const GRACE_DAYS = 7;
const ACTIVE = ['scheduled', 'running'] as const;

export interface PrivacyServiceOptions {
  data: DataAccess;
  now?: () => Date;
  /** Revokes every web session of the user at the identity provider (T-103). */
  revokeSessions?: (userId: string) => Promise<void>;
}

type Row = typeof deletionRequests.$inferSelect;

const view = (row: Row | undefined): DeletionStatus => ({
  status: (row?.status as DeletionStatus['status'] | undefined) ?? 'none',
  requestedAt: row?.requestedAt?.toISOString() ?? null,
  scheduledFor:
    row !== undefined &&
    (row.status === 'scheduled' || row.status === 'running') &&
    row.scheduledFor
      ? new Date(row.scheduledFor).toISOString()
      : null,
});

/**
 * Deletion request, cancel and status. Writes go through the `account_deletion` system scope for
 * the caller's own user id because `deletion_requests` is worker-only; the scope's policies limit
 * every statement to that one user. Handlers run outside the request transaction (externalIo).
 */
export function createPrivacyService(opts: PrivacyServiceOptions): PrivacyService {
  const { data } = opts;
  const now = () => opts.now?.() ?? new Date();
  const sys = <T>(
    userId: string,
    reason: string,
    fn: Parameters<DataAccess['withSystemTx']>[1],
  ) => {
    const traceId = `privacy:${randomUUID()}`;
    return data.withSystemTx(
      { scope: 'account_deletion', userId, reason, traceId },
      fn,
    ) as Promise<T>;
  };

  const latest = async (
    tx: Parameters<Parameters<DataAccess['withSystemTx']>[1]>[0],
    userId: string,
  ) =>
    (
      await tx
        .select()
        .from(deletionRequests)
        .where(eq(deletionRequests.userId, userId))
        .orderBy(desc(deletionRequests.requestedAt), desc(deletionRequests.id))
        .limit(1)
    )[0];

  return {
    async requestDeletion(userId) {
      const status = await sys<DeletionStatus>(userId, 'request account deletion', async (tx) => {
        const current = await latest(tx, userId);
        if (current !== undefined && (ACTIVE as readonly string[]).includes(current.status))
          return view(current);
        const requestedAt = now();
        const scheduledFor = new Date(requestedAt.getTime() + GRACE_DAYS * 86_400_000);
        const [row] = await tx
          .insert(deletionRequests)
          .values({
            userId,
            requestedAt,
            scheduledFor: scheduledFor.toISOString(),
            status: 'scheduled',
          })
          .returning();
        await tx.update(users).set({ status: 'pending_deletion' }).where(eq(users.id, userId));
        // Immediate effects: no new automation, no live extension tokens.
        await tx
          .update(extensionPairings)
          .set({ revokedAt: requestedAt })
          .where(and(eq(extensionPairings.userId, userId), isNull(extensionPairings.revokedAt)));
        await tx
          .update(profiles)
          .set({ autonomy: 'manual' })
          .where(and(eq(profiles.userId, userId), eq(profiles.autonomy, 'auto')));
        await tx.insert(auditEvents).values({
          userId,
          actor: `user:${userId}`,
          action: 'account.delete.request',
          targetType: 'user',
          targetId: userId,
          reason: 'user_request',
        });
        return view(row);
      });
      await opts.revokeSessions?.(userId);
      return status;
    },

    cancelDeletion: (userId) =>
      sys<DeletionStatus>(userId, 'cancel account deletion', async (tx) => {
        const current = await latest(tx, userId);
        if (current === undefined || current.status !== 'scheduled')
          throw new AppError('conflict', 'No scheduled deletion to cancel');
        const [row] = await tx
          .update(deletionRequests)
          .set({ status: 'cancelled' })
          .where(
            and(
              eq(deletionRequests.id, current.id),
              inArray(deletionRequests.status, ['scheduled']),
            ),
          )
          .returning();
        // Auto stays off (design 3.1); only the account state is restored.
        await tx.update(users).set({ status: 'active' }).where(eq(users.id, userId));
        await tx.insert(auditEvents).values({
          userId,
          actor: `user:${userId}`,
          action: 'account.delete.cancel',
          targetType: 'user',
          targetId: userId,
          reason: 'user_request',
        });
        return view(row);
      }),

    deletionStatus: (userId) =>
      sys<DeletionStatus>(userId, 'read deletion status', async (tx) =>
        view(await latest(tx, userId)),
      ),
  };
}
