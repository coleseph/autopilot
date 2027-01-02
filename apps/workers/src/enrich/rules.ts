/**
 * The rules step (T-824, F-51): the first thing that happens to a stored job. Title, level, place,
 * work type and pay are read by fixed rules, a batch in one transaction. It never reads the model
 * budget and never calls a model, so a day with no budget left still ends with every job readable.
 *
 * A job whose text was enriched before (the shared cache, by content hash) becomes `full` here, at no
 * cost. A job whose title an active profile targets is left in line for the model (`enrich_status`
 * stays pending); any other is done at the basic level. Either way it goes on to its role at once.
 */
import { ENRICHMENT_VERSION, fromModelSeniority, readEarlyCareer } from '@autopilot/core';
import {
  activeDemandTitleIds,
  applyEnrichments,
  countRulesFailure,
  getEnrichments,
  listRulesWaiting,
  lockForRules,
  refreshRolesOfJobs,
  type DataAccess,
  type EnrichedJobWrite,
  type EnrichmentRow,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { drain, halves } from '../processing/drain.js';
import { lookupMemory, prepareJobs, type LookupMemory, type PreparedJob } from './prepare.js';

export const ROUTE_NAMES = {
  requirements: 'extractRequirements',
  knockouts: 'extractKnockouts',
} as const;
export const COMBINED_ROUTE_NAMES = {
  requirements: 'extractJobFacts',
  knockouts: 'extractJobFacts',
} as const;

/** Jobs in one transaction: small enough that the crawl never waits long for a row. */
const UNIT = 250;
const WINDOW = 10_000;
const DEFAULT_WIDTH = 2;

export interface RulesOptions {
  /** Jobs listed at most in this run; default: until none waits. */
  readonly limit?: number;
  readonly unit?: number;
  readonly width?: number;
  readonly budgetMs?: number;
  readonly signal?: AbortSignal;
  /** Put every job in line for the model, in demand or not (backfills and tests). */
  readonly enrichAll?: boolean;
}

export interface RulesSummary {
  readonly read: number;
  /** Jobs set aside after failing on their own; each counts an attempt. */
  readonly setAside: number;
  readonly lastError?: unknown;
  readonly drained: boolean;
}

/** Read from the posting; or, for a job an employer wrote in the app, exactly what they stated. */
function placeAndPay(p: PreparedJob): Pick<EnrichedJobWrite, 'remoteType' | 'comp' | 'locations'> {
  const { stated, compMin: min, compMax: max, compCurrency: currency, remoteType } = p.job;
  if (stated === null || min === null || max === null || currency === null)
    return {
      remoteType: p.norm.remoteType,
      comp: p.norm.comp,
      locations: p.norm.locations.map((l) => ({ ...l })),
    };
  const { payOrigMin, payOrigMax } = p.job;
  const original =
    payOrigMin === null || payOrigMax === null ? null : { min: payOrigMin, max: payOrigMax };
  const pay = { min, max, currency, period: stated.period, original };
  const comp = { ...pay, source: 'employer' as const };
  return { remoteType, comp, locations: 'kept' };
}

/** T-854: what the posting says it is (internship, co-op, graduate programme, entry level), by rule. */
function earlyCareerOf(p: PreparedJob): NonNullable<EnrichedJobWrite['earlyCareer']> {
  const read = readEarlyCareer({ title: p.job.title, text: p.job.descriptionText });
  return { kind: read.kind, askedTooMuch: read.askedTooMuch };
}

/** One job's write, from the rules and the model's enrichment when there is one. */
export function writeOf(
  p: PreparedJob,
  enrichment: EnrichmentRow | null,
  route: EnrichedJobWrite['route'],
): EnrichedJobWrite {
  const modelSeniority = fromModelSeniority(enrichment?.modelSeniority ?? null);
  return {
    jobId: p.job.id,
    contentHash: p.job.contentHash,
    titleId: p.title?.titleId ?? null,
    titleMatchScore: p.title?.score ?? null,
    seniority: p.norm.seniority ?? modelSeniority,
    senioritySource:
      p.norm.seniority !== null ? 'title' : modelSeniority !== null ? 'model' : 'none',
    ...placeAndPay(p),
    earlyCareer: earlyCareerOf(p),
    level: enrichment === null ? 'basic' : 'full',
    enrichment,
    route,
  };
}

async function readUnit(
  tx: Tx,
  ids: readonly string[],
  demand: ReadonlySet<string> | 'all',
  memory: LookupMemory,
): Promise<number> {
  const jobs = await lockForRules(tx, ids);
  if (jobs.length === 0) return 0;
  const prepared = await prepareJobs(tx, jobs, memory);
  const cached = await getEnrichments(
    tx,
    jobs.map((j) => j.contentHash),
    ENRICHMENT_VERSION,
  );
  const written = await applyEnrichments(
    tx,
    prepared.map((p) => {
      const enrichment = cached.get(p.job.contentHash) ?? null;
      const route =
        enrichment !== null && COMBINED_ROUTE_NAMES.requirements in enrichment.promptVersions
          ? COMBINED_ROUTE_NAMES
          : ROUTE_NAMES;
      // T-894 D3: a job of an unconfirmed board is written basic; its adder's next match run upgrades it.
      const wanted =
        !p.job.onUnconfirmedBoard &&
        (demand === 'all' || (p.title !== null && demand.has(p.title.titleId)));
      return { ...writeOf(p, enrichment, route), awaitsModel: enrichment === null && wanted };
    }),
    { regroup: true },
  );
  // T-961 D4: a posting that is already in a role shows its new facts at once.
  await refreshRolesOfJobs(tx, {
    jobIds: written,
    reason: 'enrichment',
    traceId: currentOrigin().traceId,
  });
  return written.length;
}

export async function runRulesPass(
  data: DataAccess,
  options: RulesOptions = {},
): Promise<RulesSummary> {
  const sys = <T>(reason: string, fn: (tx: Tx) => Promise<T>) =>
    data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn);
  const unit = options.unit ?? UNIT;
  const memory = lookupMemory();
  const aside = new Set<string>();
  let left = options.limit ?? Number.POSITIVE_INFINITY;
  let demand: ReadonlySet<string> | 'all' = 'all';
  const s = await drain<readonly string[]>({
    list: async () => {
      if (left <= 0) return [];
      if (options.enrichAll !== true)
        demand = new Set(await sys('read demanded titles', (tx) => activeDemandTitleIds(tx)));
      const ids = (
        await sys('list jobs waiting for the rules', (tx) =>
          listRulesWaiting(tx, Math.min(WINDOW, left) + aside.size),
        )
      ).filter((id) => !aside.has(id));
      left -= ids.length;
      const units: string[][] = [];
      for (let i = 0; i < ids.length; i += unit) units.push(ids.slice(i, i + unit));
      return units;
    },
    process: (ids) => sys('read jobs by the rules', (tx) => readUnit(tx, ids, demand, memory)),
    split: halves,
    setAside: async (ids) => {
      for (const id of ids) {
        aside.add(id);
        await sys('count a failed rules run', (tx) => countRulesFailure(tx, id));
      }
    },
    width: options.width ?? DEFAULT_WIDTH,
    budgetMs: options.budgetMs ?? 5 * 60_000,
    signal: options.signal,
  });
  return { read: s.done, setAside: s.setAside, lastError: s.lastError, drained: s.drained };
}
