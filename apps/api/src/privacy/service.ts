import { AppError, type DeletionStatus, type ExportStatus } from '@autopilot/contracts';
import {
  EXPORT_DOWNLOAD_CLEANUP_GRACE_SECONDS,
  EXPORT_DOWNLOAD_TTL_SECONDS,
  EXPORT_DOWNLOADS_PER_HOUR,
  EXPORT_TTL_DAYS,
  exportArchiveRef,
  exportObjectKey,
  exportTempKey,
} from '@autopilot/core';
import {
  auditEvents,
  deletionRequests,
  dropNativePush,
  enqueueOutbox,
  exportJobs,
  extensionPairings,
  profiles,
  users,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gte, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { UserTx } from '../deps';
import type { KeyProvider } from '../experience/types';
import type { ObjectStore } from '../files/ports';
import type { PrivacyService } from './types';

/** Grace period before the deletion workflow may run (docs/design/T-210.md section 3.1). */
export const GRACE_DAYS = 7;
const ACTIVE = ['scheduled', 'running'] as const;
/** One export request per user per this many hours (design 2.1). */
export const EXPORT_REQUEST_WINDOW_HOURS = 24;
const ACTIVE_EXPORT = ['queued', 'running'] as const;
/** Outbox key per export, so a retried request never starts a second workflow. */
export const exportOutboxKey = (exportId: string): string => `export:${exportId}`;

export interface PrivacyServiceOptions {
  data: DataAccess;
  now?: () => Date;
  /**
   * Revokes the user's web sessions at the identity provider, except `keepSessionId` (the one the
   * request came from, which still needs the status and cancel screens), and denies the paired
   * devices the request just revoked (a phone that asked is not among them, T-906) so their access tokens stop at once (T-103, T-803). Required:
   * an optional hook the composition root forgot to supply left every session live for the grace
   * period (audit 2 F-28). Must be safe to repeat: a retried request calls it again.
   */
  revokeSessions: (input: {
    readonly userId: string;
    readonly keepSessionId: string | null;
    readonly pairingIds: readonly string[];
  }) => Promise<void>;
  /** Opens sealed archives for download. Without it the download route answers `unavailable`. */
  exports?: { keys: KeyProvider; store: ObjectStore };
}

type ExportRow = typeof exportJobs.$inferSelect;

const exportView = (row: ExportRow): ExportStatus => ({
  exportId: row.id,
  status: row.status as ExportStatus['status'],
  requestedAt: row.createdAt.toISOString(),
  expiresAt: row.status === 'ready' ? row.expiresAt.toISOString() : null,
});

const latestExport = async (tx: Tx, userId: string): Promise<ExportRow | undefined> =>
  (
    await tx
      .select()
      .from(exportJobs)
      .where(eq(exportJobs.userId, userId))
      .orderBy(desc(exportJobs.createdAt), desc(exportJobs.id))
      .limit(1)
  )[0];

const filenameFor = (row: ExportRow): string =>
  `autopilot-export-${row.createdAt.toISOString().slice(0, 10)}.zip`;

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
    return data.withSystemTx(
      { scope: 'account_deletion', userId, reason, trace: currentOrigin() },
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
    async requestDeletion(userId, keep = {}) {
      const keepSessionId = keep.sessionId ?? null;
      const keepPairingId = keep.pairingId ?? null;
      let pairingIds: readonly string[] = [];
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
        pairingIds = (
          await tx
            .update(extensionPairings)
            .set({ revokedAt: requestedAt })
            .where(
              and(
                eq(extensionPairings.userId, userId),
                isNull(extensionPairings.revokedAt),
                // The phone the request came from stays paired (T-906). A NULL pairing_id never
                // matches ne(), so it is kept in the revoke set explicitly.
                keepPairingId === null
                  ? undefined
                  : or(
                      isNull(extensionPairings.pairingId),
                      ne(extensionPairings.pairingId, keepPairingId),
                    ),
              ),
            )
            .returning({ pairingId: extensionPairings.pairingId })
        )
          .map((p) => p.pairingId)
          .filter((id): id is string => id !== null);
        // Rotation leaves several refresh-token rows per device; the deny set is per device.
        pairingIds = [...new Set(pairingIds)];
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
      // T-934: a revoked phone keeps no push token (its own transaction: the system scope has no grant).
      if (pairingIds.length > 0)
        await data.withUserTx(userId, (utx) => dropNativePush(utx, userId, pairingIds));
      await opts.revokeSessions({ userId, keepSessionId, pairingIds });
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

    requestExport: (userId) =>
      data.withUserTx(userId, async (utx) => {
        const tx = utx;
        // Serialises concurrent requests from one user so the limits below cannot be raced.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`export:${userId}`}))`);
        const current = await latestExport(tx, userId);
        if (current !== undefined && (ACTIVE_EXPORT as readonly string[]).includes(current.status))
          throw new AppError('conflict', 'An export is already being prepared');
        const at = now();
        if (
          current !== undefined &&
          at.getTime() - current.createdAt.getTime() < EXPORT_REQUEST_WINDOW_HOURS * 3_600_000
        )
          throw new AppError('rate_limited', 'One export per 24 hours');
        const [row] = await tx
          .insert(exportJobs)
          .values({
            userId,
            status: 'queued',
            // Same clock as the 24-hour check above, so the window cannot drift from the DB clock.
            createdAt: at,
            // Provisional; the worker sets the real expiry when the archive is ready.
            expiresAt: new Date(at.getTime() + EXPORT_TTL_DAYS * 86_400_000),
          })
          .returning();
        if (row === undefined) throw new AppError('internal', 'export row not created');
        await enqueueOutbox(tx, {
          userId,
          topic: 'workflow.export',
          payload: { exportId: row.id, userId },
          trace: currentOrigin(),
          idempotencyKey: exportOutboxKey(row.id),
        });
        await writeAudit(tx, {
          userId,
          actor: `user:${userId}`,
          action: 'export.request',
          target: { type: 'export', id: row.id },
          reason: 'user_request',
        });
        return exportView(row);
      }),

    exportStatus: (userId) =>
      data.withUserTx(userId, async (tx) => {
        const row = await latestExport(tx, userId);
        return { export: row === undefined ? null : exportView(row) };
      }),

    async ownsExport(tx: UserTx, userId: string, exportId: string) {
      const rows = await (tx as Tx)
        .select({ id: exportJobs.id })
        .from(exportJobs)
        .where(and(eq(exportJobs.id, exportId), eq(exportJobs.userId, userId)))
        .limit(1);
      return rows.length === 1;
    },

    async downloadExport(userId, exportId) {
      const io = opts.exports;
      if (io === undefined) throw new AppError('internal', 'Exports are not configured');
      const at = now();
      const nonce = randomUUID();
      const linkExpiresAt = new Date(at.getTime() + EXPORT_DOWNLOAD_TTL_SECONDS * 1000);
      // Checks, rate limit, audit and the cleanup job commit together before any copy exists, so
      // every staged copy has a delete scheduled even if this process dies right after staging.
      const row = await data.withUserTx(userId, async (utx) => {
        const tx = utx;
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`export-dl:${exportId}`}))`);
        const [r] = await tx
          .select()
          .from(exportJobs)
          .where(and(eq(exportJobs.id, exportId), eq(exportJobs.userId, userId)))
          .limit(1);
        if (r === undefined) throw new AppError('not_found', 'Export not found');
        if (r.status !== 'ready' || r.expiresAt.getTime() <= at.getTime())
          throw new AppError('conflict', 'This export is not available for download');
        const [recent] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.userId, userId),
              eq(auditEvents.action, 'export.download'),
              eq(auditEvents.targetId, exportId),
              // created_at is stamped by the database, so the window uses the database clock too.
              gte(auditEvents.createdAt, sql`now() - interval '1 hour'`),
            ),
          );
        if ((recent?.n ?? 0) >= EXPORT_DOWNLOADS_PER_HOUR)
          throw new AppError('rate_limited', 'Too many downloads of this export; try again later');
        await enqueueOutbox(tx, {
          userId,
          topic: 'workflow.export_download_cleanup',
          payload: {
            userId,
            exportId,
            nonce,
            deleteAfterMs: linkExpiresAt.getTime() + EXPORT_DOWNLOAD_CLEANUP_GRACE_SECONDS * 1000,
          },
          trace: currentOrigin(),
          idempotencyKey: `export-dl:${exportId}:${nonce}`,
        });
        await writeAudit(tx, {
          userId,
          actor: `user:${userId}`,
          action: 'export.download',
          target: { type: 'export', id: exportId },
          reason: 'user_request',
        });
        return r;
      });
      // Key and object I/O happen outside any transaction (T-102 AC 3).
      const key = await io.keys.get(userId);
      const sealed = await io.store.get('clean', exportObjectKey(userId, exportId));
      if (sealed === null) throw new AppError('conflict', 'This export is no longer available');
      const archive = key.decrypt(exportArchiveRef(userId, exportId), sealed);
      const tempKey = exportTempKey(userId, exportId, nonce);
      await io.store.put('clean', tempKey, archive);
      const url = await io.store.presignGet('clean', tempKey, {
        filename: filenameFor(row),
        ttlSeconds: EXPORT_DOWNLOAD_TTL_SECONDS,
      });
      return { url, expiresAt: linkExpiresAt.toISOString() };
    },
  };
}
