/**
 * Budget pacing and the spend forecast for model enrichment (T-713 design section 6, AC 4).
 *
 * Pacing: before a sync pass claims jobs it reads what is left of the route budget (one integer,
 * from `llm_budget_remaining`) and claims no more than `floor(remaining * 0.8 / worst case per
 * job)`, so the pass stops cleanly instead of hitting `over_budget` midway. The other 20% stays
 * free for profile upgrades. Forecast: today's settled spend plus the in-demand backlog at the
 * recent mean cost per job, with the share expected to go by batch at half price.
 */
import { worstCaseMicros } from '@autopilot/llm-gateway';

/** Share of the remaining route budget one pass may plan to spend (the rest is upgrade headroom). */
export const PACING_SHARE = 0.8;
/** Input tokens assumed for one posting when sizing the worst case (a long description). */
export const PACING_INPUT_TOKENS = 6_000;
/** Batch usage is billed at half price (design section 5). */
export const BATCH_PRICE_FACTOR = 0.5;
/** Used for the in-demand share before enough jobs are written to measure it. */
export const DEFAULT_DEMAND_SHARE = 0.15;

/** Jobs the pass may claim now: 0 when the budget cannot cover even one job's worst case. */
export function pacedClaimLimit(args: {
  readonly remainingMicros: number;
  readonly worstCasePerJobMicros: number;
  readonly requested: number;
}): number {
  const { remainingMicros, worstCasePerJobMicros, requested } = args;
  if (!(worstCasePerJobMicros > 0)) throw new Error('worst case per job must be positive');
  if (!(remainingMicros > 0)) return 0;
  const fit = Math.floor((remainingMicros * PACING_SHARE) / worstCasePerJobMicros);
  return Math.max(0, Math.min(Math.trunc(requested), fit));
}

/** Worst case of the two model calls one posting takes (requirements and knockouts). */
export function worstCasePerJobMicros(
  routes: readonly {
    readonly model: Parameters<typeof worstCaseMicros>[0];
    readonly maxTokens: number;
  }[],
): number {
  return routes.reduce(
    (sum, r) => sum + worstCaseMicros(r.model, PACING_INPUT_TOKENS, r.maxTokens),
    0,
  );
}

/** Share of written jobs that are in demand (full), or the default before there are any. */
export function demandShare(done: number, full: number): number {
  return done > 0 ? Math.min(1, Math.max(0, full / done)) : DEFAULT_DEMAND_SHARE;
}

/**
 * Forecast of the route's spend by the end of the backlog: settled today + the in-demand backlog
 * (pending jobs at the demand share, plus basic jobs already in demand) at the mean cost per job,
 * with `batchShare` of it billed at half price.
 */
export function spendForecastMicros(args: {
  readonly settledTodayMicros: number;
  readonly pending: number;
  readonly basicInDemand: number;
  readonly demandShare: number;
  readonly meanCostPerJobMicros: number;
  readonly batchShare: number;
}): number {
  const backlog = args.pending * args.demandShare + args.basicInDemand;
  const share = Math.min(1, Math.max(0, args.batchShare));
  const perJob = args.meanCostPerJobMicros * (1 - share * (1 - BATCH_PRICE_FACTOR));
  return Math.ceil(args.settledTodayMicros + backlog * perJob);
}
