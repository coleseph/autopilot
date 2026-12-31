/**
 * T-827: the daily archive of closed jobs (packages/db/src/job-archive.ts). Small batches, one
 * transaction each, so no row stays locked for long. A run that is cut off loses nothing: what it
 * archived is no longer due, and the next run starts at the oldest job again.
 */
import {
  archiveClosedJobs,
  deleteEnrichments,
  listUnusedEnrichments,
  type ArchiveBatch,
  type ArchiveCursor,
  type DataAccess,
} from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';

export const ARCHIVE_BATCH = 200;
/** The most model readings one run deletes; the next run goes on. */
const MAX_ENRICHMENTS = 50_000;
const ENRICHMENT_BATCH = 1_000;

export interface JobArchiveSummary {
  readonly looked: number;
  readonly archived: number;
  readonly enrichmentsDeleted: number;
}

export async function runJobArchive(deps: {
  readonly data: DataAccess;
  readonly batch?: number;
  readonly now?: Date;
}): Promise<JobArchiveSummary> {
  const request = {
    scope: 'job_closure' as const,
    reason: 'archive closed jobs nobody uses',
    trace: currentOrigin(),
  };
  const { now } = deps;
  let looked = 0;
  let archived = 0;
  let after: ArchiveCursor | null = null;
  do {
    const cursor: ArchiveCursor | null = after;
    const batch: ArchiveBatch = await deps.data.withSystemTx(request, (tx) =>
      archiveClosedJobs(tx, { after: cursor, limit: deps.batch ?? ARCHIVE_BATCH, now }),
    );
    looked += batch.looked;
    archived += batch.archived;
    after = batch.next;
  } while (after !== null);

  const unused = await deps.data.withSystemTx(request, (tx) =>
    listUnusedEnrichments(tx, { limit: MAX_ENRICHMENTS, now }),
  );
  let enrichmentsDeleted = 0;
  for (let i = 0; i < unused.length; i += ENRICHMENT_BATCH) {
    const ids = unused.slice(i, i + ENRICHMENT_BATCH);
    enrichmentsDeleted += await deps.data.withSystemTx(request, (tx) => deleteEnrichments(tx, ids));
  }
  if (archived + enrichmentsDeleted > 0) {
    await deps.data.withSystemTx(request, (tx) =>
      writeAudit(tx, {
        userId: null,
        actor: 'system:job_archive',
        action: 'data.delete',
        target: {
          type: 'system_scope',
          id: `jobs.text:${String(archived)},job_enrichments:${String(enrichmentsDeleted)}`,
        },
        reason: 'retention',
      }),
    );
  }
  return { looked, archived, enrichmentsDeleted };
}
