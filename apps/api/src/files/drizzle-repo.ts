import { files, type DataAccess } from '@autopilot/db';
import { and, eq } from 'drizzle-orm';
import type { FileRow, FilesRepo } from './ports';

/** files table access; each call is one short RLS-scoped transaction (never held across I/O). */
export function createDrizzleFilesRepo(data: DataAccess): FilesRepo {
  return {
    insert: (row) =>
      data.withUserTx(row.userId, async (tx) => {
        await tx.insert(files).values(row);
      }),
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
    remove: (userId, fileId) =>
      data.withUserTx(userId, async (tx) => {
        await tx.delete(files).where(and(eq(files.id, fileId), eq(files.userId, userId)));
      }),
  };
}
