/**
 * The enrichment batch workflow (T-713 part 3b, docs/design/T-713.md section 5). Backlog work, jobs
 * whose title an active profile targets but that are only basic, goes through the Message Batches
 * API at half price. Nothing a user waits on does: profile upgrades and new in-demand jobs stay
 * synchronous (pass.ts, upgrade.ts).
 *
 * One run does, in order:
 *  1. collect every open batch: ended ones are settled and their answers fill the shared cache; a
 *     batch still running after 24 h is cancelled and its hold released;
 *  2. release the jobs of every finished set: when the whole set was collected they go back to
 *     pending and the ordinary pass makes them full, every model answer being a shared-cache hit
 *     (a lost item costs at most one synchronous call); when any of it expired they are only
 *     unmarked and stay basic for a later run;
 *  3. submit a new set: up to `maxItems` backlog jobs, one batch per route (requirements and
 *     knockouts), taken together as a group. If the second batch cannot be created the first is
 *     cancelled, so a set is never half sent.
 *
 * Every step is its own short transaction; no database transaction is open across a provider
 * call. Only job ids, content hashes and posting text (all S0) touch the gateway.
 */
import { ENRICHMENT_VERSION } from '@autopilot/core';
import {
  activeDemandTitleIds,
  batchCandidates,
  closeLlmBatch,
  listFinishedBatches,
  listOpenLlmBatches,
  loadBatchJobs,
  markJobsInBatch,
  markJobsPending,
  recordLlmBatch,
  releaseBatchJobs,
  type BatchJob,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import {
  MAX_BATCH_ITEMS,
  extractKnockouts,
  extractRequirements,
  isLlmError,
  type BatchGateway,
  type BatchHandle,
  type BatchSubmission,
  type Gateway,
  type LlmRoute,
} from '@autopilot/llm-gateway';
import { currentTraceId } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';
import { runEnrichPass, type EnrichDeps } from './pass.js';

export interface EnrichBatchDeps {
  readonly data: DataAccess;
  readonly gateway: Gateway & BatchGateway;
}

export interface EnrichBatchOptions {
  /** Backlog jobs sent per set; default and ceiling `MAX_BATCH_ITEMS`. */
  readonly maxItems?: number;
  readonly signal?: AbortSignal;
  readonly now?: () => Date;
}

export interface EnrichBatchSummary {
  /** Batches whose results were collected this run. */
  readonly collected: number;
  /** Batches cancelled for running past 24 hours. */
  readonly expired: number;
  /** Job sets submitted this run (0 or 1). */
  readonly submitted: number;
  /** Jobs sent in the set submitted this run. */
  readonly items: number;
  /** Jobs made full from collected answers this run. */
  readonly upgraded: number;
  /** Jobs unmarked without an upgrade (their set expired, or they closed). */
  readonly released: number;
  /** Batches that could not be polled or cancelled this run (retried next run). */
  readonly failed: number;
  /**
   * Holds left open because a create failed after the provider may have accepted it. They expire on
   * their own (at most 26 h), and until then count against the route's two-batch cap.
   */
  readonly ambiguousHolds: readonly string[];
  /** The route budget or the batch cap refused the new set. */
  readonly budgetDenied: boolean;
}

/** One batch per route and every route's answer is needed: the two routes the pass calls. */
const ROUTES: readonly LlmRoute<unknown>[] = [extractRequirements, extractKnockouts];
/** A batch ends or expires within 24 h at the provider; past this we give up on it. */
export const BATCH_MAX_AGE_MS = 24 * 3_600_000;
const FINISHED_PER_RUN = 20;

function scoped<T>(
  data: DataAccess,
  scope: 'enrich_batch' | 'discovery',
  reason: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return data.withSystemTx({ scope, reason, traceId: currentTraceId() ?? randomUUID() }, fn);
}

/** The exact input `pass.ts` sends, so a batched answer is the cache entry the pass looks up. */
const inputFor = (job: BatchJob) => ({
  title: job.title.slice(0, 300),
  description: job.descriptionText,
});

interface Counters {
  collected: number;
  expired: number;
  upgraded: number;
  released: number;
  failed: number;
}

async function collectOpen(
  deps: EnrichBatchDeps,
  now: Date,
  c: Counters,
  signal?: AbortSignal,
): Promise<void> {
  for (const route of ROUTES) {
    const open = await scoped(deps.data, 'enrich_batch', 'list open batches', (tx) =>
      listOpenLlmBatches(tx, route.name),
    );
    for (const row of open) {
      if (signal?.aborted === true) return;
      const handle: BatchHandle = { batchId: row.providerBatchId, holdId: row.reservationId };
      let status;
      try {
        status = await deps.gateway.collectBatch(route, handle);
      } catch {
        c.failed += 1; // a provider hiccup on one batch must not stop the others; next run retries
        continue;
      }
      if (status.state === 'ended') {
        // A batch that ends after its age limit with items not done was cut short by our own cancel
        // (or expired at the provider): its set is incomplete, so it closes as expired and its jobs
        // are only unmarked. One that finished everything late is still a normal collection.
        const late = now.getTime() - row.createdAt.getTime() > BATCH_MAX_AGE_MS;
        const incomplete = status.results.some((r) => !r.ok);
        if (late && incomplete) {
          await scoped(deps.data, 'enrich_batch', 'close expired batch', (tx) =>
            closeLlmBatch(tx, row.id, 'expired'),
          );
          c.expired += 1;
        } else {
          await scoped(deps.data, 'enrich_batch', 'close collected batch', (tx) =>
            closeLlmBatch(tx, row.id, 'collected'),
          );
          c.collected += 1;
        }
      } else if (now.getTime() - row.createdAt.getTime() > BATCH_MAX_AGE_MS) {
        let outcome;
        try {
          outcome = await deps.gateway.cancelBatch(route, handle);
        } catch {
          c.failed += 1; // one failed cancel must not stop the others; next run asks again
          continue;
        }
        // Still winding down at the provider: the hold carries the unsettled spend, so the row stays
        // open and the next run cancels (idempotent) and collects again.
        if (outcome === 'pending') continue;
        await scoped(deps.data, 'enrich_batch', 'close expired batch', (tx) =>
          closeLlmBatch(tx, row.id, 'expired'),
        );
        c.expired += 1;
      }
    }
  }
}

/** Returns the ids of jobs put back to pending (the caller runs the pass over them). */
async function releaseFinished(deps: EnrichBatchDeps, c: Counters): Promise<string[]> {
  const finished = await scoped(deps.data, 'enrich_batch', 'list finished batches', (tx) =>
    listFinishedBatches(tx, FINISHED_PER_RUN),
  );
  const pending: string[] = [];
  for (const lost of [false, true]) {
    const ids = finished.filter((f) => f.lost === lost).map((f) => f.id);
    if (ids.length === 0) continue;
    await scoped(deps.data, 'discovery', 'release batch jobs', async (tx) => {
      const jobs = await loadBatchJobs(tx, ids);
      const back = await releaseBatchJobs(
        tx,
        jobs.map((j) => j.id),
        { upgrade: !lost },
      );
      pending.push(...back);
      c.released += jobs.length - back.length;
    });
  }
  return pending;
}

async function upgrade(deps: EnrichDeps, ids: readonly string[], c: Counters): Promise<void> {
  if (ids.length === 0) return;
  const s = await runEnrichPass(deps, { only: ids, limit: ids.length, enrichAll: true });
  c.upgraded += s.enriched - s.basic;
}

interface Sent {
  readonly route: LlmRoute<unknown>;
  readonly sub: BatchSubmission<unknown>;
}

/** Submits one batch per route; cancels the ones already accepted if a later one fails. */
async function submitGroup(
  gateway: BatchGateway,
  inputs: readonly { key: string; input: unknown }[],
): Promise<{ sent: Sent[]; denied: boolean; ambiguousHold?: string }> {
  const sent: Sent[] = [];
  try {
    for (const route of ROUTES) {
      sent.push({ route, sub: await gateway.submitBatch(route, inputs) });
    }
    return { sent, denied: false };
  } catch (err) {
    for (const s of sent)
      if (s.sub.handle) await gateway.cancelBatch(s.route, s.sub.handle).catch(() => undefined);
    if (isLlmError(err, 'over_budget') || isLlmError(err, 'budget_unavailable'))
      return { sent: [], denied: true };
    // The provider may have accepted this batch: its hold stays open to expire. Nothing is tracked
    // (the Batches API takes no client tag to look it up by), so the set is simply not marked and
    // the next run sends it again once a slot is free.
    if (isLlmError(err) && err.ambiguousHoldId !== undefined)
      return { sent: [], denied: false, ambiguousHold: err.ambiguousHoldId };
    throw err;
  }
}

async function submitNew(
  deps: EnrichBatchDeps,
  maxItems: number,
): Promise<{ items: number; denied: boolean; ready: string[]; ambiguous: string[] }> {
  const demand = await scoped(deps.data, 'discovery', 'read demanded titles', (tx) =>
    activeDemandTitleIds(tx),
  );
  const jobs = await scoped(deps.data, 'discovery', 'select batch candidates', (tx) =>
    batchCandidates(tx, demand, ENRICHMENT_VERSION, maxItems),
  );
  if (jobs.length === 0) return { items: 0, denied: false, ready: [], ambiguous: [] };
  const { sent, denied, ambiguousHold } = await submitGroup(
    deps.gateway,
    jobs.map((j) => ({ key: j.id, input: inputFor(j) })),
  );
  if (denied) return { items: 0, denied: true, ready: [], ambiguous: [] };
  if (ambiguousHold !== undefined)
    return { items: 0, denied: false, ready: [], ambiguous: [ambiguousHold] };

  // The set: every job both routes accepted (cached or sent); a rejected input is left alone.
  const rejected = new Set(sent.flatMap((s) => s.sub.rejected.map((r) => r.key)));
  const ids = jobs.map((j) => j.id).filter((id) => !rejected.has(id));
  const handles = sent.flatMap((s) => (s.sub.handle ? [{ route: s.route, sub: s.sub }] : []));
  if (handles.length === 0) return { items: 0, denied: false, ready: ids, ambiguous: [] };

  const groupId = randomUUID();
  const rows: string[] = [];
  try {
    for (const { route, sub } of handles) {
      const handle = sub.handle as BatchHandle;
      rows.push(
        await scoped(deps.data, 'enrich_batch', 'record submitted batch', (tx) =>
          recordLlmBatch(tx, {
            route: route.name,
            providerBatchId: handle.batchId,
            reservationId: handle.holdId,
            groupId,
            itemCount: new Set(sub.submitted.map((s) => s.fixtureKey)).size,
          }),
        ),
      );
    }
  } catch (err) {
    // The provider accepted work we cannot track: cancel it so its hold is released.
    for (const { route, sub } of handles)
      if (sub.handle) await deps.gateway.cancelBatch(route, sub.handle).catch(() => undefined);
    throw err;
  }
  const marked = await scoped(deps.data, 'discovery', 'mark jobs in batch', (tx) =>
    markJobsInBatch(tx, ids, rows[0] as string),
  );
  return { items: marked.length, denied: false, ready: [], ambiguous: [] };
}

export async function runEnrichBatch(
  deps: EnrichBatchDeps,
  options: EnrichBatchOptions = {},
): Promise<EnrichBatchSummary> {
  const now = (options.now ?? (() => new Date()))();
  const c: Counters = { collected: 0, expired: 0, upgraded: 0, released: 0, failed: 0 };
  await collectOpen(deps, now, c, options.signal);
  const pending = await releaseFinished(deps, c);
  await upgrade(deps, pending, c);
  if (options.signal?.aborted === true)
    return { ...c, submitted: 0, items: 0, budgetDenied: false, ambiguousHolds: [] };
  const sub = await submitNew(deps, Math.min(options.maxItems ?? MAX_BATCH_ITEMS, MAX_BATCH_ITEMS));
  // Jobs both routes already had cached need no batch: upgrade them now (cache hits, no cost).
  const ready = await scoped(deps.data, 'discovery', 'mark cached jobs pending', (tx) =>
    markJobsPending(tx, sub.ready),
  );
  await upgrade(deps, ready, c);
  return {
    ...c,
    submitted: sub.items > 0 ? 1 : 0,
    items: sub.items,
    budgetDenied: sub.denied,
    ambiguousHolds: sub.ambiguous,
  };
}
