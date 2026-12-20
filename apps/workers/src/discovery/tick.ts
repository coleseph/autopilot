/**
 * Discovery tick for the workers app (T-301): claims due boards from the database,
 * refreshes them through @autopilot/sources outside any transaction, stores the
 * jobs with their terms flags, and records each board's outcome.
 */
import {
  claimDueBoards,
  ensureJobSources,
  reconcileBoardListing,
  recordBoardCheck,
  upsertDiscoveredJobs,
  type DataAccess,
  type DiscoveredJob,
  type Tx,
} from '@autopilot/db';
import { currentTraceId } from '@autopilot/observability';
import {
  runDiscoveryTick,
  type BoardStore,
  type ConnectorRegistry,
  type DiscoveryRuntime,
  type JobRecord,
  type JobSink,
  type TickSummary,
} from '@autopilot/sources';
import { randomUUID } from 'node:crypto';

function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx(
    { scope: 'discovery', reason, traceId: currentTraceId() ?? randomUUID() },
    fn,
  );
}

export function dbBoardStore(data: DataAccess): BoardStore {
  return {
    claimDue: (limit) => sys(data, 'claim due boards', (tx) => claimDueBoards(tx, limit)),
    record: (board, outcome) =>
      sys(data, 'record board check', (tx) =>
        recordBoardCheck(
          tx,
          board.id,
          outcome.status === 'ok'
            ? { status: 'ok', etag: outcome.etag }
            : { status: outcome.status },
        ),
      ),
  };
}

/** The stored subset of a job record (applyUrl is checked by T-307 before it is kept). */
function toDiscovered(j: JobRecord): DiscoveredJob {
  return {
    externalId: j.externalId,
    canonicalUrl: j.canonicalUrl,
    title: j.title,
    location: j.location,
    remoteType: j.remoteType,
    compMin: j.compMin,
    compMax: j.compMax,
    compCurrency: j.compCurrency,
    descriptionText: j.descriptionText,
    postedAt: j.postedAt,
    termsFlags: j.termsFlags,
  };
}

export function dbJobSink(data: DataAccess, sourceIds: ReadonlyMap<string, string>): JobSink {
  return {
    upsert: async (board, jobs) => {
      const bySource = new Map<string, JobRecord[]>();
      for (const j of jobs) bySource.set(j.sourceKey, [...(bySource.get(j.sourceKey) ?? []), j]);
      await sys(data, 'store discovered jobs', async (tx) => {
        for (const [key, list] of bySource) {
          const sourceId = sourceIds.get(key);
          if (sourceId === undefined) throw new Error(`source ${key} is not registered`);
          await upsertDiscoveredJobs(tx, {
            sourceId,
            boardId: board.id,
            jobs: list.map(toDiscovered),
          });
        }
        // Closed detection (T-706): a job is closed only after two complete listings without it, six
        // hours apart, and a mass close (over max(5, half the board)) is held until a later listing confirms it. An empty list is
        // treated as an outage, not as "every job closed". Failed, blocked and not-modified listings
        // never reach this sink at all.
        if (jobs.length > 0) await reconcileBoardListing(tx, board.id);
      });
    },
  };
}

/** Registers the connectors' sources, then runs one tick. */
export async function runDiscovery(
  data: DataAccess,
  registry: ConnectorRegistry,
  runtime: DiscoveryRuntime,
  limit = 50,
): Promise<TickSummary> {
  const sourceIds = await sys(data, 'register sources', (tx) =>
    ensureJobSources(
      tx,
      registry
        .sources()
        .map((s) => ({ key: s.key, name: s.name, terms: s.terms, licenceNote: s.licenceNote })),
    ),
  );
  return runDiscoveryTick(
    { store: dbBoardStore(data), registry, sink: dbJobSink(data, sourceIds), ...runtime },
    limit,
  );
}
