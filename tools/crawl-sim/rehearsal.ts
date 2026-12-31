/**
 * T-832: the crawl rehearsal. From an empty database, three workers run the real lane loops, the
 * real connectors, the real host limiter and shared budget, and the real steps after the crawl
 * (fixed rules, then duplicates and roles), against the fake internet of internet.ts. Everything
 * reads one simulated clock, the database included, so eight days cost the real time of the work
 * done in them. The run ends with a record of what was measured (measures.ts) and a verdict
 * (gates.ts).
 *
 * The first simulated day is the first load. The days after it are upkeep: sites add, edit and
 * take down postings every day, a host goes down, another throttles, a few sites put up a bot
 * check, a worker dies in the middle of its boards and all workers are replaced one after the
 * other, as a deploy does.
 */
import { withSystemTrace } from '../../packages/observability/src/index.js';
import { MemoryKv } from '../../packages/kv/src/index.js';
import {
  BOARD_CONNECTORS,
  ConnectorRegistry,
  CRAWL_LANES,
  createDiscoveryRuntime,
  LIST_MAX_BYTES,
  type CrawlLane,
  type DiscoveryRuntime,
  type SourceConnector,
} from '../../packages/sources/src/index.js';
import type { DataAccess } from '../../packages/db/src/index.js';
import { loginDataAccess, type TestDatabase } from '../../packages/db/src/__tests__/db.js';
import {
  onDatabaseClock,
  realClockCalls,
  transactionTimes,
} from '../../packages/db/src/__tests__/db.js';
import { runDedupePass } from '../../apps/workers/src/dedupe/pass.js';
import { runLanes, type LaneEvent } from '../../apps/workers/src/discovery/lane-loop.js';
import { SimClock } from '../../apps/workers/src/discovery/sim-clock.js';
import { runRulesPass } from '../../apps/workers/src/enrich/rules.js';
import { createRehearsalDatabase, markSearchable, seedBoards, seedCatalogs } from './database.js';
import { Internet } from './internet.js';
import { STANDARD_PLAN, type RehearsalOptions } from './sizes.js';
import { measure } from './measures.js';
import {
  FULL_BOARDS,
  scaledBudget,
  START_MS,
  type DayRecord,
  type ProcessingTotals,
  type RunRecord,
} from './record.js';
import { DAY_MS, HOUR_MS, World } from './world.js';

const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';
const MINUTE_MS = 60_000;
/**
 * How often the steps after the crawl run. The product runs them every 15 and 30 seconds; the
 * rehearsal looks less often, which can only make a job searchable later, never sooner.
 */
const STEPS_EVERY_MS = 5 * MINUTE_MS;

/** The connector as it was before T-821: the list waits for every posting's detail, in turn. */
function serialDetails(c: SourceConnector): SourceConnector {
  if (c.fetchDetail === undefined) return c;
  const one: NonNullable<SourceConnector['fetchDetail']> = (p, client, signal) =>
    c.fetchDetail?.(p, client, signal) ?? Promise.resolve(p);
  const rest: SourceConnector = { ...c };
  delete (rest as { detail?: unknown }).detail;
  return {
    ...rest,
    async list(board, client, signal) {
      const listed = await c.list(board, client, signal);
      const postings = [];
      for (const p of listed.postings) postings.push(await one(p, client, signal));
      return { ...listed, postings };
    },
  };
}

interface Running {
  readonly stop: () => void;
  readonly kill: () => void;
  readonly done: Promise<void>;
}

export interface Stage {
  readonly o: RehearsalOptions;
  readonly world: World;
  readonly scale: number;
  readonly sim: SimClock;
  readonly net: Internet;
  readonly tdb: TestDatabase;
  readonly registry: ConnectorRegistry;
  readonly runtimeFor: (lane: CrawlLane) => DiscoveryRuntime;
  readonly outcomes: Map<string, number>;
  readonly pools: DataAccess[];
  /** The database time of each transaction (database-clock.ts). */
  readonly times: () => bigint;
  generation: number;
}

function tally(map: Map<string, number>, key: string, by = 1): void {
  map.set(key, (map.get(key) ?? 0) + by);
}

function note(stage: Stage, e: LaneEvent): void {
  if (e.kind === 'refresh') tally(stage.outcomes, e.outcome);
  else if (e.kind === 'timeout' || e.kind === 'lease_lost') tally(stage.outcomes, e.kind);
  else if (e.kind === 'shape_failed') tally(stage.outcomes, 'shape_failed');
  else if (e.kind === 'detail') {
    tally(stage.outcomes, 'details_read', e.batch.read);
    tally(stage.outcomes, 'details_unreadable', e.batch.unreadable);
    if (e.batch.stop !== null) tally(stage.outcomes, `detail_batches_${e.batch.stop}`);
  }
}

/** Starts one worker process's lane loops on connection pool `slot`. */
function startWorker(stage: Stage, slot: number): Running {
  const { sim, scale } = stage;
  const pool = stage.pools[slot] as DataAccess;
  const stop = new AbortController();
  let dead = false;
  // A killed worker's database calls fail from then on, as its connections would.
  const mortal: DataAccess = {
    ...pool,
    withSystemTx: (request, fn) =>
      dead ? Promise.reject(new Error('worker killed')) : pool.withSystemTx(request, fn),
  };
  stage.generation += 1;
  const small = scale < 1;
  const done = runLanes({
    data: sim.track(onDatabaseClock(mortal, stage.times)),
    registry: stage.registry,
    runtimeFor: stage.runtimeFor,
    settings: small
      ? {
          ...CRAWL_LANES,
          ats_feed: { ...CRAWL_LANES.ats_feed, slots: 4 },
          company_site: { ...CRAWL_LANES.company_site, slots: 2 },
        }
      : CRAWL_LANES,
    lanes: ['ats_feed', 'company_site'],
    worker: `sim-worker-${String(slot)}-${String(stage.generation)}`,
    clock: sim.lane,
    signal: stop.signal,
    gaugeEveryMs: 0,
    companyPagesEveryMs: 0,
    // An idle lane looks again less often at a small size, like every budget, up to five minutes.
    idleMaxMs: Math.min(5 * MINUTE_MS, 30_000 / Math.min(1, scale)),
    onEvent: (e) => {
      note(stage, e);
    },
  }).catch((err: unknown) => {
    if (!dead) throw err;
  });
  return {
    stop: () => {
      stop.abort();
    },
    kill: () => {
      dead = true;
      stop.abort();
    },
    done,
  };
}

/** Runs the plan's kills and deploys on the simulated clock. */
async function operate(stage: Stage, workers: Running[], signal: AbortSignal): Promise<void> {
  const plan = stage.o.plan ?? STANDARD_PLAN;
  const { sim } = stage;
  const events = [
    ...plan.kills.map((k) => ({ atMs: START_MS + k.atHour * HOUR_MS, kill: k })),
    ...plan.deployAtHours.map((h) => ({ atMs: START_MS + h * HOUR_MS, kill: undefined })),
  ].sort((a, b) => a.atMs - b.atMs);
  const replace = async (slot: number, hard: boolean, downMs: number): Promise<void> => {
    const old = workers[slot];
    if (old === undefined) return;
    if (hard) old.kill();
    else old.stop();
    await old.done;
    await sim.lane.sleep(downMs, signal);
    if (!signal.aborted) workers[slot] = startWorker(stage, slot);
  };
  for (const e of events) {
    await sim.lane.sleep(e.atMs - sim.nowMs, signal);
    if (signal.aborted) return;
    if (e.kill !== undefined) {
      tally(stage.outcomes, 'worker_killed');
      await replace(e.kill.worker, true, e.kill.downMinutes * MINUTE_MS);
    } else {
      tally(stage.outcomes, 'deploys');
      for (let slot = 0; slot < workers.length; slot += 1)
        await replace(slot, false, 2 * MINUTE_MS);
    }
  }
}

/** Why a step set a job aside: the database's own message, which names no posting. */
function reasonOf(err: unknown): string {
  if (!(err instanceof Error)) return 'unknown';
  const cause = err.cause instanceof Error ? err.cause.message : err.message;
  return cause.slice(0, 160);
}

/**
 * The steps after the crawl, every five simulated minutes. Their real duration is added to the
 * simulated clock before the result counts, so slow processing shows as late jobs.
 */
async function processing(
  stage: Stage,
  data: DataAccess,
  totals: ProcessingTotals,
  signal: AbortSignal,
): Promise<void> {
  const { sim, tdb } = stage;
  while (!signal.aborted) {
    const started = performance.now();
    const rules = await withSystemTrace('discovery.rules', () => runRulesPass(data, { signal }));
    const roles = await withSystemTrace('discovery.dedupe', () => runDedupePass(data, { signal }));
    const real = Math.round(performance.now() - started);
    totals.rulesRead += rules.read;
    totals.rolesGiven += roles.fingerprinted;
    totals.setAside += rules.setAside + roles.setAside;
    for (const e of [rules.lastError, roles.lastError])
      if (e !== undefined) tally(stage.outcomes, `step_error: ${reasonOf(e)}`);
    if (rules.read + roles.fingerprinted > 0) {
      totals.realMs += real;
      if (sim.nowMs < START_MS + DAY_MS) totals.realMsFirstDay += real;
      await sim.lane.sleep(real, signal);
      await markSearchable(tdb.pool, sim.nowMs);
    }
    await sim.lane.sleep(STEPS_EVERY_MS, signal);
  }
}

async function setStage(o: RehearsalOptions, world: World): Promise<Stage> {
  const scale = o.boards / FULL_BOARDS;
  const sim = new SimClock(START_MS);
  const plan = o.plan ?? STANDARD_PLAN;
  const net = new Internet({
    world,
    seed: o.seed ?? 1,
    now: () => sim.nowMs,
    sleep: sim.ms.sleep,
    windowMsOf: (host) => scaledBudget(host, scale).windowMs,
    outages: plan.outages.map((x) => ({
      host: x.host,
      kind: x.kind,
      fromMs: START_MS + x.fromHour * HOUR_MS,
      toMs: START_MS + (x.fromHour + x.hours) * HOUR_MS,
    })),
    errorRate: 0.002,
    hangRate: 0.000_5,
    etagFor: ['lever', 'ashby'],
  });
  const tdb = await createRehearsalDatabase();
  await seedCatalogs(tdb.pool);
  await seedBoards(tdb.pool, world);
  const store = new MemoryKv(() => sim.nowMs);
  const connectors =
    o.fault === 'serial_details' ? BOARD_CONNECTORS.map(serialDetails) : BOARD_CONNECTORS;
  const pools: DataAccess[] = [];
  for (let i = 0; i <= (o.workers ?? 3); i += 1)
    pools.push(await loginDataAccess(tdb, 'worker', { max: 8 }));
  return {
    o,
    world,
    scale,
    sim,
    net,
    tdb,
    registry: new ConnectorRegistry(connectors),
    runtimeFor: () =>
      createDiscoveryRuntime({
        userAgent: UA,
        clock: sim.ms,
        resolve: net.resolve,
        transport: net.transport,
        // The fake internet sends plain bytes (internet.ts), so size is judged once, decoded.
        limits: { maxWireBytes: LIST_MAX_BYTES },
        sharedBudget: { store, jitterMs: () => 0, budgetFor: (host) => scaledBudget(host, scale) },
      }),
    outcomes: new Map(),
    pools,
    times: transactionTimes(() => sim.nowMs),
    generation: 0,
  };
}

/**
 * True when the real time allowed ran out before `run` ended. Code that spins without letting the
 * simulated clock move (a claim loop that asks again at once) never ends a run by itself.
 */
async function outOfTime(run: Promise<void>, deadlineAt: number): Promise<boolean> {
  const state = { over: false };
  void run.then(() => {
    state.over = true;
  });
  while (!state.over) {
    if (Date.now() >= deadlineAt) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

const stallOf = (nowMs: number, began: number): NonNullable<RunRecord['stalled']> => ({
  simulatedHour: Math.round(((nowMs - START_MS) / HOUR_MS) * 10) / 10,
  realMinutes: Math.round((Date.now() - began) / 6_000) / 10,
});

/** Ends the workers: in order when the run finished, cut off like a kill when it stalled. */
async function comeToRest(
  sim: SimClock,
  workers: readonly Running[],
  side: readonly Promise<void>[],
  stalled: boolean,
): Promise<void> {
  if (stalled) {
    for (const w of workers) w.kill();
    return;
  }
  for (const w of workers) w.stop();
  const state = { finished: false };
  const all = Promise.all([...workers.map((w) => w.done), ...side]).then(() => {
    state.finished = true;
  });
  await sim.run(() => state.finished, HOUR_MS);
  await all;
}

const asError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));
const newTotals = (): ProcessingTotals => ({
  rulesRead: 0,
  rolesGiven: 0,
  setAside: 0,
  realMs: 0,
  realMsFirstDay: 0,
});

/** Runs the rehearsal and returns its record. The database is dropped at the end. */
export async function rehearse(o: RehearsalOptions): Promise<RunRecord> {
  const world = new World({ seed: o.seed ?? 1, boards: o.boards, startMs: START_MS, ...o.world });
  const stage = await setStage(o, world);
  const { sim, tdb } = stage;
  const began = Date.now();
  const stopAll = new AbortController();
  const totals = newTotals();
  let open = true;
  const closePools = async (): Promise<void> => {
    if (!open) return;
    open = false;
    for (const p of stage.pools) await (p as DataAccess & { close(): Promise<void> }).close();
  };
  try {
    const workerCount = o.workers ?? 3;
    const workers = Array.from({ length: workerCount }, (_, slot) => startWorker(stage, slot));
    const steps = sim.track(onDatabaseClock(stage.pools[workerCount] as DataAccess, stage.times));
    // A side task that fails ends the run at the next day's end, with its error.
    let broken: unknown;
    const side = [
      processing(stage, steps, totals, stopAll.signal),
      operate(stage, workers, stopAll.signal),
    ].map((p) =>
      p.catch((err: unknown) => {
        broken ??= err;
      }),
    );
    const days: DayRecord[] = [];
    let stalled: RunRecord['stalled'] = null;
    for (let day = 1; day <= o.days && stalled === null; day += 1) {
      const dayRun = sim.run(() => broken !== undefined, START_MS + day * DAY_MS - sim.nowMs);
      const stood = await outOfTime(dayRun, began + (o.maxRealMs ?? Infinity));
      if (broken !== undefined) throw asError(broken);
      if (stood) stalled = stallOf(sim.nowMs, began);
      const record = await measure(stage, { day, totals, began });
      days.push(record);
      o.log?.(JSON.stringify({ day, realS: record.realSeconds, open: record.totals.openJobs }));
    }
    stopAll.abort();
    await comeToRest(sim, workers, side, stalled !== null);
    // A closed connection writes its function counts; give the server a moment to do it.
    await closePools();
    await new Promise((resolve) => setTimeout(resolve, 500));
    return {
      boards: o.boards,
      days,
      scale: stage.scale,
      seed: o.seed ?? 1,
      fault: o.fault ?? null,
      stalled,
      realClockCalls: await realClockCalls(tdb.pool),
    };
  } finally {
    stopAll.abort();
    await closePools();
    if (o.keepDatabase === true) {
      o.log?.(`database kept: ${tdb.name}`);
      await tdb.pool.end();
    } else await tdb.drop();
  }
}
