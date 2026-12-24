/**
 * Discovery tick for the workers app (T-301): claims due boards from the database,
 * refreshes them through @autopilot/sources outside any transaction, stores the
 * jobs with their terms flags, and records each board's outcome.
 */
import { GreenhouseJobSchema, greenhouseApiToSchema } from '@autopilot/ats-adapters';
import type { FormSchema } from '@autopilot/ats-core';
import {
  claimDueBoards,
  ensureJobSources,
  loadListingHashes,
  markPostingsSeen,
  reconcileBoardListing,
  recordBoardCheck,
  recordPostingFormSchema,
  upsertDiscoveredJobs,
  type BoardCheck,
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
  type RecordedOutcome,
  type TickSummary,
  type UnchangedPosting,
} from '@autopilot/sources';
import { createHash, randomUUID } from 'node:crypto';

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
        recordBoardCheck(tx, board.id, toBoardCheck(outcome)),
      ),
    listingHashes: (board) =>
      sys(data, 'load listing hashes', (tx) => loadListingHashes(tx, board.id)),
  };
}

function toBoardCheck(outcome: RecordedOutcome): BoardCheck {
  switch (outcome.status) {
    case 'ok':
      return {
        status: 'ok',
        etag: outcome.etag,
        lastModified: outcome.lastModified,
        listingHash: outcome.listingHash,
        changed: outcome.changed,
        swept: outcome.swept,
        next: outcome.next,
      };
    case 'not_modified':
      return {
        status: 'not_modified',
        next: outcome.next,
        ...(outcome.etag === undefined ? {} : { etag: outcome.etag }),
        ...(outcome.lastModified === undefined ? {} : { lastModified: outcome.lastModified }),
      };
    case 'unsupported':
    case 'failed':
      return { status: outcome.status };
  }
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
    listingHash: j.listingHash,
  };
}

/**
 * The fill engine's form schema for a listed posting (T-408 §5). Only the ATS adapter converts a
 * vendor payload, so the schema the worker stores is the one the extension's page and the API's
 * fill plan agree on. A payload that does not parse is skipped: the job then has no schema, as
 * before, and answer prep reports `no_schema`.
 */
const FORM_CONVERTERS: Readonly<Record<string, (json: unknown) => FormSchema | null>> = {
  greenhouse: (json) => {
    const parsed = GreenhouseJobSchema.safeParse(json);
    if (!parsed.success) return null;
    try {
      return greenhouseApiToSchema(parsed.data);
    } catch {
      return null;
    }
  },
};

export function formSchemaOf(job: JobRecord): FormSchema | null {
  const d = job.formDetail;
  if (d === undefined || !Object.hasOwn(FORM_CONVERTERS, d.ats)) return null;
  return FORM_CONVERTERS[d.ats]?.(d.json) ?? null;
}

/** Content address: the same form on many postings is one `form_schemas` row. */
export function formSchemaSignature(schema: FormSchema): string {
  return `api:${createHash('sha256').update(JSON.stringify(schema)).digest('hex')}`;
}

export function dbJobSink(data: DataAccess, sourceIds: ReadonlyMap<string, string>): JobSink {
  return {
    upsert: async (board, jobs, unchanged = []) => {
      const sourceId = (key: string): string => {
        const id = sourceIds.get(key);
        if (id === undefined) throw new Error(`source ${key} is not registered`);
        return id;
      };
      const bySource = new Map<string, JobRecord[]>();
      for (const j of jobs) bySource.set(j.sourceKey, [...(bySource.get(j.sourceKey) ?? []), j]);
      const seenBySource = new Map<string, UnchangedPosting[]>();
      for (const u of unchanged) {
        seenBySource.set(u.sourceKey, [...(seenBySource.get(u.sourceKey) ?? []), u]);
      }
      await sys(data, 'store discovered jobs', async (tx) => {
        for (const [key, list] of bySource) {
          await upsertDiscoveredJobs(tx, {
            sourceId: sourceId(key),
            boardId: board.id,
            jobs: list.map(toDiscovered),
          });
        }
        for (const j of jobs) {
          const schema = formSchemaOf(j);
          if (schema === null) continue;
          await recordPostingFormSchema(tx, {
            boardId: board.id,
            externalId: j.externalId,
            ats: schema.ats,
            signature: formSchemaSignature(schema),
            schema,
          });
        }
        // T-714 §4: postings listed again with the same list entry are only marked seen, in the
        // same transaction, so the closure check below sees the whole listing.
        for (const [key, seen] of seenBySource) {
          await markPostingsSeen(tx, { sourceId: sourceId(key), seen });
        }
        // Closed detection (T-706): a job is closed only after two complete listings without it, six
        // hours apart, and a mass close (over max(5, half the board)) is held until a later listing confirms it. An empty list is
        // treated as an outage, not as "every job closed". Failed, blocked and not-modified listings
        // never reach this sink at all.
        if (jobs.length + unchanged.length > 0) await reconcileBoardListing(tx, board.id);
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
