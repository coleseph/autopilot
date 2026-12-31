/**
 * The daily care of the copies employers received (T-969 section 7, review conditions 4 and 9).
 *
 * 1. A withdrawn copy whose hold is over loses its content and its key, in the database. From then on
 *    nobody can read its file either.
 * 2. Every stored file that no copy names is deleted: the files of step 1, and what an attempt left behind
 *    when it did not commit. A file younger than a day is left alone, because an attempt stores its file
 *    minutes before it commits. The database compares the keys with the copies in one statement.
 *
 * Idempotent: a run that stops half way leaves the rest to the next one.
 */
import { shredSharedCopies, unreferencedSharedFiles, type DataAccess } from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import type { SharedFiles } from './shared-files.js';

const BATCH = 500;
/** Far longer than one attempt to send can take, retries included: each retry stores a file of its own. */
export const SHARED_FILE_MIN_AGE_MS = 24 * 60 * 60 * 1000;

export async function runSharedCopySweep(deps: {
  readonly data: DataAccess;
  readonly files: SharedFiles;
  readonly now?: () => Date;
  readonly batchSize?: number;
}): Promise<{ readonly shredded: number; readonly filesDeleted: number }> {
  const trace = currentOrigin();
  const request = { scope: 'shared_copies', trace } as const;
  const batch = deps.batchSize ?? BATCH;
  let shredded = 0;
  for (;;) {
    const n = await deps.data.withSystemTx({ ...request, reason: 'shred withdrawn copies' }, (tx) =>
      shredSharedCopies(tx, batch, trace.traceId),
    );
    shredded += n;
    if (n < batch) break;
  }
  const before = new Date((deps.now ?? (() => new Date()))().getTime() - SHARED_FILE_MIN_AGE_MS);
  const filesDeleted = await deps.files.erase(
    (keys) =>
      deps.data.withSystemTx({ ...request, reason: 'find files no copy names' }, (tx) =>
        unreferencedSharedFiles(tx, keys),
      ),
    before,
  );
  if (shredded > 0 || filesDeleted > 0)
    // Numbers only: no copy, organisation or object key.
    await deps.data.withSystemTx({ ...request, reason: 'shared copy sweep audit' }, (tx) =>
      writeAudit(tx, {
        userId: null,
        actor: 'system:shared_copies',
        action: 'data.delete',
        target: {
          type: 'system_scope',
          id: `shared_copies:${String(shredded)}:files${String(filesDeleted)}`,
        },
        reason: 'retention',
      }),
    );
  return { shredded, filesDeleted };
}
