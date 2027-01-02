/**
 * `pnpm ops:bootstrap-jobs` (T-834): from an empty job database to a full one, in stages.
 *
 * 1. Check the settings, and refuse production unless `allowProd` is set.
 * 2. Import the company directory (CC BY 4.0, its attribution is printed), which never adds a board
 *    twice, and hold its new boards back.
 * 3. Release them a stage at a time (default 100, then 1,000, then all). After each stage wait until
 *    the released boards have been looked at, read the T-828 ledger (`rolloutState`) and stop by
 *    itself when too many fail, a hiring system's boards mostly fail (a bad connector), a board is
 *    paused, or a host passed its budget.
 *
 * All state lives in the database: a killed run is started again with the same command and goes on
 * from the ledger. Nothing here reaches a hiring system; the crawl workers do that.
 */
import {
  holdNewDirectoryBoards,
  releaseHeldBoards,
  rolloutState,
  type DataAccess,
  type RolloutState,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { DIRECTORY_ATTRIBUTION } from '@autopilot/sources';
import { runDirectorySeed } from '../registry/index.js';

export type Stage = number | 'all';

export interface BootstrapOptions {
  readonly env: 'dev' | 'test' | 'staging' | 'prod';
  /** Production needs this, and only this, spelled out (`--i-mean-production`). */
  readonly allowProd?: boolean;
  readonly stages?: readonly Stage[];
  /** Largest share of looked-at boards that may be failing before the rollout stops. */
  readonly maxFailingShare?: number;
  /** A hiring system with at least this many looked-at boards and over half failing is a bad connector. */
  readonly connectorMinBoards?: number;
  readonly maxPaused?: number;
  /** Share of a stage's boards that must be looked at before its numbers are read. */
  readonly settledShare?: number;
  /** How long one run waits for a stage to settle before it stops with `waiting`. */
  readonly waitMs?: number;
  readonly pollMs?: number;
}

export interface BootstrapDeps {
  readonly data: DataAccess;
  /** The directory file's text; left out on a resume when it was imported already. */
  readonly directoryText?: string | undefined;
  readonly now?: () => Date;
  /** How to wait between polls; the command passes a real timer, tests pass a fake crawl. */
  readonly sleep: (ms: number) => Promise<void>;
  readonly log?: (line: string) => void;
}

export type BootstrapResult =
  | { readonly status: 'done'; readonly state: RolloutState }
  | { readonly status: 'waiting'; readonly stage: Stage; readonly state: RolloutState }
  | {
      readonly status: 'stopped';
      readonly stage: Stage;
      readonly reason: string;
      readonly state: RolloutState;
    };

export const DEFAULT_STAGES: readonly Stage[] = [100, 1_000, 'all'];

function sys<T>(data: DataAccess, reason: string, fn: Parameters<DataAccess['withSystemTx']>[1]) {
  return data.withSystemTx(
    { scope: 'discovery', reason, trace: currentOrigin() },
    fn,
  ) as Promise<T>;
}

/** Why the rollout must stop on these numbers, or null. Pure. */
export function stopReason(state: RolloutState, o: BootstrapOptions): string | null {
  const share = o.maxFailingShare ?? 0.15;
  if (state.checked > 0 && state.failing / state.checked > share)
    return `${String(state.failing)} of ${String(state.checked)} looked-at boards fail (limit ${String(share * 100)}%)`;
  const min = o.connectorMinBoards ?? 5;
  const bad = state.bySystem.find((s) => s.checked >= min && s.failing * 2 > s.checked);
  if (bad !== undefined)
    return `the ${bad.ats} connector fails on ${String(bad.failing)} of ${String(bad.checked)} boards`;
  if (state.paused > (o.maxPaused ?? 0))
    return `${String(state.paused)} boards are paused (bot check, robots.txt or terms)`;
  if (state.hostHolds > 0)
    return `${String(state.hostHolds)} hosts passed their budget and are on hold`;
  return null;
}

function progressLine(stage: Stage | 'start', s: RolloutState): string {
  const why = Object.entries(s.reasons)
    .map(([k, v]) => `${k} ${String(v)}`)
    .join(', ');
  return `stage ${String(stage)}: held ${String(s.held)}, released ${String(s.released)}, looked at ${String(s.checked)}, failing ${String(s.failing)}${why === '' ? '' : ` (${why})`}, paused ${String(s.paused)}, jobs ${String(s.jobs)}`;
}

export async function runBootstrap(
  deps: BootstrapDeps,
  opts: BootstrapOptions,
): Promise<BootstrapResult> {
  if (opts.env === 'prod' && opts.allowProd !== true)
    throw new Error('refusing to run against production without --i-mean-production');
  const now = deps.now ?? (() => new Date());
  const { sleep } = deps;
  const log = deps.log ?? (() => undefined);
  const stages = opts.stages ?? DEFAULT_STAGES;
  const state = () =>
    sys<RolloutState>(deps.data, 'bootstrap ledger', (tx) => rolloutState(tx, now()));

  if (deps.directoryText !== undefined) {
    const seed = await runDirectorySeed(deps.data, deps.directoryText);
    log(`directory: ${JSON.stringify(seed)}`);
    log(`licence: ${DIRECTORY_ATTRIBUTION}`);
  }
  const held = await sys<number>(deps.data, 'bootstrap hold', (tx) => holdNewDirectoryBoards(tx));
  log(`held ${String(held)} new directory boards`);

  for (const stage of stages) {
    let s = await state();
    const early = stopReason(s, opts);
    if (early !== null) return { status: 'stopped', stage, reason: early, state: s };
    const total = s.held + s.released;
    const target = stage === 'all' ? total : Math.min(stage, total);
    const more = Math.max(0, target - s.released);
    if (more > 0) {
      const n = await sys<number>(deps.data, 'bootstrap release', (tx) =>
        releaseHeldBoards(tx, more, now()),
      );
      log(`released ${String(n)} boards for stage ${String(stage)}`);
    }
    const deadline = now().getTime() + (opts.waitMs ?? 3_600_000);
    for (;;) {
      s = await state();
      const settled = Math.ceil(target * (opts.settledShare ?? 0.95));
      if (s.checked >= settled) break;
      const quick = stopReason(s, opts);
      if (quick !== null) return { status: 'stopped', stage, reason: quick, state: s };
      if (now().getTime() >= deadline) return { status: 'waiting', stage, state: s };
      await sleep(opts.pollMs ?? 30_000);
    }
    log(progressLine(stage, s));
    const why = stopReason(s, opts);
    if (why !== null) return { status: 'stopped', stage, reason: why, state: s };
  }
  return { status: 'done', state: await state() };
}
