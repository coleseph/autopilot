import { currentOrigin } from '@autopilot/observability';
import { enqueueOutbox, files, type DataAccess, type Tx } from '@autopilot/db';
import { and, eq, isNull } from 'drizzle-orm';
import type { FileRow, FilesRepo } from './ports';

/** files table access; each call is one short RLS-scoped transaction (never held across I/O). */
export function createDrizzleFilesRepo(data: DataAccess): FilesRepo {
  return {
    insert: (row) =>
      data.withUserTx(row.userId, async (tx) => {
        await tx.insert(files).values(row);
      }),
    async ownedInTx(tx, userId, fileId) {
      const [row] = await (tx as Tx)
        .select({ id: files.id })
        .from(files)
        .where(and(eq(files.id, fileId), eq(files.userId, userId)));
      return row !== undefined;
    },
    get: (userId, fileId) =>
      data.withUserTx(userId, async (tx) => {
        const [row] = await tx
          .select()
          .from(files)
          .where(and(eq(files.id, fileId), eq(files.userId, userId)));
        return row ? (row as FileRow) : null;
      }),
    update: (userId, fileId, patch) =>
      data.withUserTx(userId, async (tx) => {
        await tx
          .update(files)
          .set(patch)
          .where(and(eq(files.id, fileId), eq(files.userId, userId)));
      }),
    requestScan: (userId, fileId, versionId) =>
      data.withUserTx(userId, async (tx) => {
        const hit = await tx
          .update(files)
          .set({ scanRequestedAt: new Date(), scanVersionId: versionId })
          .where(
            and(
              eq(files.id, fileId),
              eq(files.userId, userId),
              eq(files.scanStatus, 'pending'),
              isNull(files.scanRequestedAt),
            ),
          )
          .returning({ id: files.id });
        if (hit.length === 0) return false;
        // Ids only. One scan per file: a repeated `complete` never queues a second row.
        await enqueueOutbox(tx, {
          userId,
          topic: 'files.scan',
          payload: { fileId, userId },
          trace: currentOrigin(),
          idempotencyKey: `files.scan:${fileId}`,
        });
        return true;
      }),
    remove: (userId, fileId) =>
      data.withUserTx(userId, async (tx) => {
        await tx.delete(files).where(and(eq(files.id, fileId), eq(files.userId, userId)));
      }),
  };
}
