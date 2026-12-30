/**
 * Enrichment pass (T-306 section 4.2). Claim pending jobs, normalize deterministically, take the
 * model enrichment from the shared job_enrichments table or call the gateway once per content
 * hash, then write everything for the job in one transaction. No model call happens inside a
 * database transaction, and no posting text is ever logged.
 */
import {
  ENRICHMENT_VERSION,
  fromModelSeniority,
  normalizeJob,
  placeNamesNeeded,
  validateKnockouts,
  validateRequirements,
  type GeoIndex,
  type NormalizedJobFields,
} from '@autopilot/core';
import {
  activeDemandTitleIds,
  applyEnrichment,
  refreshRolesOfJobs,
  claimPendingJobs,
  getEnrichments,
  insertEnrichment,
  loadGeoIndex,
  mapTitlesToCatalog,
  releaseClaims,
  enrichBacklog,
  meanEnrichmentCostMicros,
  routeBudgetRemaining,
  type DataAccess,
  type EnrichmentRow,
  type PendingJob,
  type Tx,
} from '@autopilot/db';
import {
  ROUTING_TABLE,
  extractJobFacts,
  extractKnockouts,
  extractRequirements,
  isLlmError,
  type BudgetLimits,
  type Gateway,
  type LlmErrorCode,
} from '@autopilot/llm-gateway';
import { type Logger } from '@autopilot/observability';
import { METRIC_EVENTS } from '@autopilot/observability/alert-rules';
import {
  demandShare,
  pacedClaimLimit,
  spendForecastMicros,
  worstCasePerJobMicros,
} from './pacing.js';

import { currentOrigin } from '@autopilot/observability';
export interface EnrichDeps {
  readonly data: DataAccess;
  readonly gateway: Gateway;
  /**
   * Use the combined extractJobFacts route: one call per posting instead of two (T-713 AC 2).
   * Off by default; turn it on only after its live eval passes both old routes' gates.
   */
  readonly combinedRoute?: boolean;
  /**
   * Budget pacing and the backlog and forecast metrics (T-713 section 6). Without it the pass
   * claims its full limit and emits nothing (tests, one-off backfills).
   */
  readonly pacing?: {
    readonly limits: BudgetLimits;
    readonly log: Pick<Logger, 'info' | 'warn'>;
  };
}

export interface EnrichOptions {
  /** Jobs claimed per pass. */
  readonly limit?: number;
  /** Jobs processed in parallel (model calls are the slow part). */
  readonly concurrency?: number;
  /** Claim only these jobs (a profile upgrade claims exactly the jobs it marked). */
  readonly only?: readonly string[];
  /** Titles that count as in demand besides the active profiles' (the profile being upgraded). */
  readonly extraDemandTitleIds?: readonly string[];
  /** Give every job the model enrichment, in demand or not (backfills and tests). Default false. */
  readonly enrichAll?: boolean;
  /** The scheduler's timeout: stops between batches; unprocessed claims expire and retry. */
  readonly signal?: AbortSignal;
}

export interface EnrichSummary {
  readonly claimed: number;
  readonly enriched: number;
  /** Jobs served from job_enrichments without a model call. */
  readonly cacheHits: number;
  /** Jobs written at the basic level: deterministic columns only, no model call (not in demand). */
  readonly basic: number;
  readonly modelCalls: number;
  readonly costUsdMicros: number;
  /** Jobs left pending after a gateway error (counted attempt), by error code. */
  readonly retried: Readonly<Record<string, number>>;
  /** The per-day budget stopped the pass; the caller pauses before the next one. */
  readonly budgetExhausted: boolean;
}

const DEFAULT_LIMIT = 50;
const DEFAULT_CONCURRENCY = 4;
export const BUDGET_PAUSE_MS = 10 * 60_000;
const ROUTE_NAMES = { requirements: 'extractRequirements', knockouts: 'extractKnockouts' } as const;
const COMBINED_ROUTE_NAMES = {
  requirements: 'extractJobFacts',
  knockouts: 'extractJobFacts',
} as const;
const pacedRoutes = (combined: boolean): readonly string[] =>
  combined ? ['extractJobFacts'] : [ROUTE_NAMES.requirements, ROUTE_NAMES.knockouts];

function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn);
}

class BudgetStop extends Error {}

interface Prepared {
  readonly job: PendingJob;
  readonly norm: NormalizedJobFields;
  readonly title: { titleId: string; score: number } | null;
}

function emptyEnrichment(job: PendingJob): EnrichmentRow {
  return {
    contentHash: job.contentHash,
    enrichmentVersion: ENRICHMENT_VERSION,
    requirements: [],
    knockouts: [],
    modelSeniority: null,
    promptVersions: {},
    costUsdMicros: 0,
  };
}

/** The two model calls and their validation for one posting. Never runs inside a transaction. */
async function callModel(
  gateway: Gateway,
  job: PendingJob,
  combined: boolean,
): Promise<{ row: EnrichmentRow; calls: number }> {
  const description = job.descriptionText;
  if (description === null || description.trim() === '') {
    return { row: emptyEnrichment(job), calls: 0 };
  }
  const input = { title: job.title.slice(0, 300), description };
  try {
    if (combined) {
      const res = await gateway.run(extractJobFacts, { userId: null }, input);
      const reqs = validateRequirements(description, res.output.requirements);
      const knockouts = validateKnockouts(description, res.output.knockouts);
      return {
        row: {
          contentHash: job.contentHash,
          enrichmentVersion: ENRICHMENT_VERSION,
          requirements: reqs.requirements,
          knockouts: knockouts.knockouts,
          modelSeniority: res.output.seniority,
          promptVersions: { [COMBINED_ROUTE_NAMES.requirements]: res.promptVersion },
          costUsdMicros: res.costUsdMicros,
        },
        calls: res.cacheHit ? 0 : 1,
      };
    }
    const [req, ko] = await Promise.all([
      gateway.run(extractRequirements, { userId: null }, input),
      gateway.run(extractKnockouts, { userId: null }, input),
    ]);
    const reqs = validateRequirements(description, req.output.requirements);
    const knockouts = validateKnockouts(description, ko.output.knockouts);
    return {
      row: {
        contentHash: job.contentHash,
        enrichmentVersion: ENRICHMENT_VERSION,
        requirements: reqs.requirements,
        knockouts: knockouts.knockouts,
        modelSeniority: req.output.seniority,
        promptVersions: {
          [ROUTE_NAMES.requirements]: req.promptVersion,
          [ROUTE_NAMES.knockouts]: ko.promptVersion,
        },
        costUsdMicros: req.costUsdMicros + ko.costUsdMicros,
      },
      calls: (req.cacheHit ? 0 : 1) + (ko.cacheHit ? 0 : 1),
    };
  } catch (err) {
    if (isLlmError(err, 'over_budget') || isLlmError(err, 'budget_unavailable')) {
      throw new BudgetStop();
    }
    throw err;
  }
}

function routeLimitMicros(limits: BudgetLimits, route: string): number {
  return (
    (limits.routeDailyMicros as Readonly<Record<string, number | undefined>>)[route] ??
    limits.defaultRouteDailyMicros
  );
}

function shared<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'llm_ledger_shared', reason, trace: currentOrigin() }, fn);
}

const worstPerJob = (combined: boolean): number =>
  worstCasePerJobMicros(
    pacedRoutes(combined).map((r) => ({
      model: ROUTING_TABLE[r as keyof typeof ROUTING_TABLE].model,
      maxTokens: ROUTING_TABLE[r as keyof typeof ROUTING_TABLE].maxTokens,
    })),
  );

/** What is left today on each paced route; the tightest one bounds the claim. */
async function remainingByRoute(
  deps: EnrichDeps & { readonly pacing: NonNullable<EnrichDeps['pacing']> },
): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const route of pacedRoutes(deps.combinedRoute === true))
    out[route] = await shared(deps.data, `read the remaining budget of ${route}`, (tx) =>
      routeBudgetRemaining(tx, {
        route,
        routeLimitMicros: routeLimitMicros(deps.pacing.limits, route),
      }),
    );
  return out;
}

/**
 * Emits `enrich.backlog` per level and `llm.route.spend_forecast` per route (design section 6).
 * It never fails the pass: a read error is logged and the pass goes on.
 */
async function reportMetrics(
  deps: EnrichDeps & { readonly pacing: NonNullable<EnrichDeps['pacing']> },
  remaining: Record<string, number>,
): Promise<void> {
  const { log, limits } = deps.pacing;
  try {
    const demand = await sys(deps.data, 'read demanded titles', (tx) => activeDemandTitleIds(tx));
    const { backlog, mean } = await sys(deps.data, 'read the enrichment backlog', async (tx) => ({
      backlog: await enrichBacklog(tx, demand),
      mean: await meanEnrichmentCostMicros(tx, 7),
    }));
    log.info('enrich backlog', {
      event: METRIC_EVENTS.enrichBacklog,
      level: 'pending',
      count: backlog.pending,
    });
    log.info('enrich backlog', {
      event: METRIC_EVENTS.enrichBacklog,
      level: 'basic',
      count: backlog.basicInDemand,
    });
    if (mean === null) return; // nothing has cost anything yet, so there is nothing to forecast
    const share = demandShare(backlog.done, backlog.full);
    const worst = worstPerJob(deps.combinedRoute === true);
    for (const route of pacedRoutes(deps.combinedRoute === true)) {
      const limit = routeLimitMicros(limits, route);
      const weight =
        worstCasePerJobMicros([
          {
            model: ROUTING_TABLE[route as keyof typeof ROUTING_TABLE].model,
            maxTokens: ROUTING_TABLE[route as keyof typeof ROUTING_TABLE].maxTokens,
          },
        ]) / worst;
      const forecast = spendForecastMicros({
        settledTodayMicros: Math.max(0, limit - (remaining[route] ?? limit)),
        pending: backlog.pending,
        basicInDemand: backlog.basicInDemand,
        demandShare: share,
        meanCostPerJobMicros: mean * weight,
        batchShare: 0,
      });
      log.info('route spend forecast', {
        event: METRIC_EVENTS.spendForecast,
        route,
        forecastMicros: forecast,
        ratio: limit > 0 ? forecast / limit : 0,
      });
    }
  } catch {
    log.warn('enrich metrics unavailable', { event: 'enrich.metrics_unavailable' });
  }
}

export async function runEnrichPass(
  deps: EnrichDeps,
  options: EnrichOptions = {},
): Promise<EnrichSummary> {
  // Pacing (design section 6): a regular pass sizes its claim to the budget left today. An
  // upgrade (`only`) is not paced; it uses the 20% headroom this leaves.
  let limit = options.limit ?? DEFAULT_LIMIT;
  const paced = deps.pacing === undefined ? undefined : { ...deps, pacing: deps.pacing };
  let remaining: Record<string, number> | undefined;
  if (paced !== undefined && options.only === undefined) {
    try {
      remaining = await remainingByRoute(paced);
    } catch {
      // Fail closed like the gateway: an unreadable budget claims nothing this pass.
      paced.pacing.log.warn('budget unreadable; not claiming', {
        event: 'enrich.pacing_unavailable',
      });
      return {
        claimed: 0,
        enriched: 0,
        cacheHits: 0,
        basic: 0,
        modelCalls: 0,
        costUsdMicros: 0,
        retried: {},
        budgetExhausted: true,
      };
    }
    limit = pacedClaimLimit({
      remainingMicros: Math.min(...Object.values(remaining)),
      worstCasePerJobMicros: worstPerJob(deps.combinedRoute === true),
      requested: limit,
    });
    if (limit === 0) {
      await reportMetrics(paced, remaining);
      return {
        claimed: 0,
        enriched: 0,
        cacheHits: 0,
        basic: 0,
        modelCalls: 0,
        costUsdMicros: 0,
        retried: {},
        budgetExhausted: true,
      };
    }
  }
  const summary = await claimAndEnrich(deps, options, limit);
  if (paced !== undefined && remaining !== undefined) await reportMetrics(paced, remaining);
  return summary;
}

async function claimAndEnrich(
  deps: EnrichDeps,
  options: EnrichOptions,
  limit: number,
): Promise<EnrichSummary> {
  const { data, gateway } = deps;
  const jobs = await sys(data, 'claim pending jobs', (tx) =>
    claimPendingJobs(tx, limit, options.only),
  );
  const retried: Record<string, number> = {};
  const totals = { enriched: 0, cacheHits: 0, basic: 0, modelCalls: 0, costUsdMicros: 0 };
  let budgetExhausted = false;
  if (jobs.length === 0) return { claimed: 0, ...totals, retried, budgetExhausted };

  // Deterministic prep: one gazetteer lookup and one catalog pass for the whole batch.
  const geo: GeoIndex = await sys(data, 'load gazetteer', (tx) =>
    loadGeoIndex(
      tx,
      placeNamesNeeded(jobs.flatMap((j) => (j.location === null ? [] : [j.location]))),
    ),
  );
  const normalized = jobs.map((job) => ({
    job,
    norm: normalizeJob(
      {
        title: job.title,
        locations: job.location === null || job.location === '' ? [] : [job.location],
        workplace: job.remoteType,
        description: job.descriptionText,
        comp: {
          min: job.compMin ?? undefined,
          max: job.compMax ?? undefined,
          currency: job.compCurrency ?? undefined,
        },
      },
      geo,
    ),
  }));
  // T-714 §5: one statement maps every title, one reads the enrichment cache for every hash.
  const prepared: Prepared[] = await sys(
    data,
    'map titles and read the enrichment cache',
    async (tx) => {
      const titles = await mapTitlesToCatalog(
        tx,
        normalized.map(({ norm }) => norm.catalogQuery).filter((q) => q !== ''),
      );
      return normalized.map(({ job, norm }) => ({
        job,
        norm,
        title: norm.catalogQuery === '' ? null : (titles.get(norm.catalogQuery) ?? null),
      }));
    },
  );
  const cached = await sys(data, 'read the enrichment cache', (tx) =>
    getEnrichments(
      tx,
      prepared.map((p) => p.job.contentHash),
      ENRICHMENT_VERSION,
    ),
  );

  // Demand (design 4.1): a job gets the model enrichment when its title is one an active profile
  // targets. The read is title ids only, from a definer function; no user data reaches the pass.
  const demand = new Set<string>(options.extraDemandTitleIds ?? []);
  if (options.enrichAll !== true)
    for (const id of await sys(data, 'read demanded titles', (tx) => activeDemandTitleIds(tx)))
      demand.add(id);
  const inDemand = (p: Prepared): boolean =>
    options.enrichAll === true || (p.title !== null && demand.has(p.title.titleId));

  // One model enrichment per content hash, even when two claimed jobs share it.
  const inflight = new Map<string, Promise<{ row: EnrichmentRow; calls: number }>>();
  const refunded: string[] = [];
  const failed: string[] = [];

  const handle = async (p: Prepared): Promise<void> => {
    const { job, norm } = p;
    if (budgetExhausted) {
      refunded.push(job.id);
      return;
    }
    let enrichment = cached.get(job.contentHash) ?? null;
    const fromCache = enrichment !== null;
    // A content-hash hit is full at no cost; otherwise only jobs in demand pay for the model.
    if (enrichment === null && inDemand(p)) {
      try {
        let pending = inflight.get(job.contentHash);
        const first = pending === undefined;
        if (pending === undefined) {
          pending = callModel(gateway, job, deps.combinedRoute === true);
          inflight.set(job.contentHash, pending);
        }
        const res = await pending;
        enrichment = res.row;
        if (first) {
          totals.modelCalls += res.calls;
          totals.costUsdMicros += res.row.costUsdMicros;
        }
      } catch (err) {
        if (err instanceof BudgetStop) {
          budgetExhausted = true;
          refunded.push(job.id);
          return;
        }
        const code: LlmErrorCode | 'unexpected' = isLlmError(err) ? err.code : 'unexpected';
        retried[code] = (retried[code] ?? 0) + 1;
        failed.push(job.id);
        return;
      }
    }
    const shared = enrichment;
    const modelSeniority = fromModelSeniority(shared?.modelSeniority ?? null);
    const seniority = norm.seniority ?? modelSeniority;
    const wrote = await sys(data, 'write enrichment', async (tx) => {
      const stored = shared === null ? null : await insertEnrichment(tx, shared);
      const applied = await applyEnrichment(tx, {
        jobId: job.id,
        contentHash: job.contentHash,
        titleId: p.title?.titleId ?? null,
        titleMatchScore: p.title?.score ?? null,
        seniority,
        senioritySource:
          norm.seniority !== null ? 'title' : modelSeniority !== null ? 'model' : 'none',
        remoteType: norm.remoteType,
        comp: norm.comp,
        locations: norm.locations.map((l) => ({ ...l })),
        level: stored === null ? 'basic' : 'full',
        enrichment: stored,
        route: deps.combinedRoute === true ? COMBINED_ROUTE_NAMES : ROUTE_NAMES,
      });
      // T-961 D4: new requirements, knockouts or title change what search shows.
      if (applied)
        await refreshRolesOfJobs(tx, {
          jobIds: [job.id],
          reason: 'enrichment',
          traceId: currentOrigin().traceId,
        });
      return applied;
    });
    if (wrote) {
      totals.enriched += 1;
      if (shared === null) totals.basic += 1;
      if (fromCache) totals.cacheHits += 1;
    }
  };

  const width = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
  for (let i = 0; i < prepared.length; i += width) {
    if (options.signal?.aborted === true) break;
    await Promise.all(prepared.slice(i, i + width).map(handle));
  }
  // Release the leases of jobs this pass did not finish. A budget stop is not the job's fault, so
  // it also gives back the attempt the claim counted.
  if (refunded.length > 0 || failed.length > 0) {
    await sys(data, 'release claims', async (tx) => {
      await releaseClaims(tx, refunded, { refund: true });
      await releaseClaims(tx, failed, { refund: false });
    });
  }
  return { claimed: jobs.length, ...totals, retried, budgetExhausted };
}

export interface EnrichLoopOptions extends EnrichOptions {
  readonly sleep: (ms: number) => Promise<void>;
  /** Stop after this many passes (backfills and tests); default unlimited until idle. */
  readonly maxPasses?: number;
}

/** Runs passes until nothing is pending; a spent budget pauses BUDGET_PAUSE_MS before retrying. */
export async function runEnrichUntilIdle(
  deps: EnrichDeps,
  options: EnrichLoopOptions,
): Promise<EnrichSummary[]> {
  const out: EnrichSummary[] = [];
  const max = options.maxPasses ?? Number.POSITIVE_INFINITY;
  while (out.length < max) {
    const s = await runEnrichPass(deps, options);
    out.push(s);
    if (s.budgetExhausted) {
      await options.sleep(BUDGET_PAUSE_MS);
      continue;
    }
    if (s.claimed === 0) break;
  }
  return out;
}
