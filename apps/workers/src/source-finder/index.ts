/**
 * The source finders' runs (T-971 D3): the index finder, the homepage finder and the posting-link
 * finder. Their only output is rows in `source_candidates`; nothing here writes a board or a job.
 *
 * Every run holds a lease on its `source_finder_runs` row, counts every request and byte against
 * its budget, and saves its cursor in the same transaction as what the step found. So a run stops
 * at the first limit it reaches, the next run starts where it stopped, and a run another worker
 * took over writes nothing more (AC 3). Network work happens outside any transaction.
 */
import {
  companiesWithoutBoard,
  declinedPageAddresses,
  feedPostingAddresses,
  FinderLeaseLost,
  lastFinderDone,
  proposeCandidates,
  reopenCandidates,
  saveFinderProgress,
  startFinderRun,
  stopFinderRun,
  type CandidateProposal,
  type CompanyToScan,
  type DataAccess,
  type FinderRun,
  type FinderStopReason,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import {
  CHECK_REPROPOSE_DAYS,
  COMMON_CRAWL_IDLE_DAYS,
  commonCrawlStep,
  CRAWL_LANES,
  CRAWLER_PRODUCT_TOKEN,
  FINDER_BUDGETS,
  FinderBudgetSpent,
  HostBudgetUnavailable,
  IndexUnavailable,
  isCommonCrawlCursor,
  isPostingLinkCursor,
  meteredFetcher,
  newestCrawl,
  proposalOfFeedAddress,
  proposalOfSubmission,
  RobotsCache,
  RunMeter,
  scanHomepage,
  startCursor,
  type CommonCrawlCursor,
  type Fetcher,
  type FinderBudget,
  type FinderName,
  type FinderProposal,
  type FinderStep,
  type PostingLinkCursor,
} from '@autopilot/sources';
import { randomUUID } from 'node:crypto';

export interface SourceFinderDeps {
  readonly data: DataAccess;
  /** The crawl runtime's fetcher: polite, on the shared per-host budget, SSRF-safe. */
  readonly fetcher: Fetcher;
  /** Holder id of this process's runs. */
  readonly worker?: string;
  /** Milliseconds, for the run's time limit. Tests pass a simulated clock. */
  readonly clockMs?: () => number;
  /** The time SQL sees; absent means the database's own. Tests pass the simulated clock's. */
  readonly now?: () => Date;
  readonly budgets?: Partial<Record<FinderName, FinderBudget>>;
  readonly leaseSeconds?: number;
  readonly signal?: AbortSignal;
}

export interface FinderRunSummary {
  readonly finder: FinderName;
  /** Why the run ended; `busy` when another worker holds the finder, `idle` when nothing was due. */
  readonly stop: FinderStopReason | 'busy' | 'idle';
  readonly requests: number;
  readonly bytes: number;
  readonly proposed: number;
  readonly seenAgain: number;
  readonly known: number;
}

const PROCESS_WORKER = `finder:${randomUUID()}`;

function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn);
}

interface StepContext {
  readonly fetcher: Fetcher;
  readonly robots: RobotsCache;
  readonly signal: AbortSignal | undefined;
}

interface Plan<C> {
  /** Where this run starts, or null when nothing is due. May fetch (it counts). */
  readonly start: (stored: unknown, ctx: StepContext) => Promise<C | null>;
  readonly step: (cursor: C, ctx: StepContext) => Promise<FinderStep<C>>;
  /** Steps one run may take (the finder's cap on companies or rows). */
  readonly maxSteps?: number;
  /** Requests one step may make. A step the request limit cannot cover whole is not started. */
  readonly stepRequests?: number;
}

function toCandidate(finder: FinderName, p: FinderProposal): CandidateProposal {
  return {
    key: p.source.key,
    url: p.source.url,
    // A person's submission is recorded as such; who it was is not carried at all.
    finder: p.foundByUser === true ? 'user' : finder,
    evidenceUrl: p.evidenceUrl,
    companyHint: p.companyHint,
    foundByUser: p.foundByUser === true,
  };
}

type StopReason = Exclude<FinderStopReason, 'lease_lost'>;

/** Errors a run ends on without failing the job: the limit was reached, or the far side is down. */
function expectedStop(err: unknown): StopReason | null {
  if (err instanceof FinderBudgetSpent) return err.reason;
  if (err instanceof IndexUnavailable || err instanceof HostBudgetUnavailable) return 'error';
  return null;
}

/** One run under way: its lease, its meter and what it has saved so far. */
interface Run {
  readonly deps: SourceFinderDeps;
  readonly finder: FinderName;
  readonly row: FinderRun;
  readonly budget: FinderBudget;
  readonly meter: RunMeter;
  readonly leaseSeconds: number;
  readonly counts: { proposed: number; seenAgain: number; known: number };
  /** The cursor of the last saved step. */
  saved: unknown;
}

const clockOf = (deps: SourceFinderDeps): Date | null => deps.now?.() ?? null;

function summaryOf(
  finder: FinderName,
  stop: FinderRunSummary['stop'],
  run?: Run,
): FinderRunSummary {
  return {
    finder,
    stop,
    requests: run?.meter.requests ?? 0,
    bytes: run?.meter.bytes ?? 0,
    proposed: run?.counts.proposed ?? 0,
    seenAgain: run?.counts.seenAgain ?? 0,
    known: run?.counts.known ?? 0,
  };
}

/** Closes the run's row. A run that was taken over meanwhile ends as `lease_lost` instead. */
async function stopRun(
  run: Run,
  reason: StopReason,
  as: FinderRunSummary['stop'] = reason,
): Promise<FinderRunSummary> {
  const { deps, meter } = run;
  try {
    await sys(deps.data, 'stop a source finder run', (tx) =>
      stopFinderRun(
        tx,
        run.row,
        reason,
        { cursor: run.saved, requests: meter.requests, bytes: meter.bytes },
        clockOf(deps),
      ),
    );
  } catch (err) {
    if (!(err instanceof FinderLeaseLost)) throw err;
    return summaryOf(run.finder, 'lease_lost', run);
  }
  return summaryOf(run.finder, as, run);
}

/**
 * One transaction: the lease check, the cursor and what the step found. A lost lease rolls all of
 * it back, so nothing is written past the point where the run was taken over.
 */
async function saveStep<C>(run: Run, out: FinderStep<C>): Promise<void> {
  const { deps, meter } = run;
  const progress = { cursor: out.cursor, requests: meter.requests, bytes: meter.bytes };
  const r = await sys(deps.data, 'save a source finder step', async (tx) => {
    await saveFinderProgress(tx, run.row, progress, run.leaseSeconds, clockOf(deps));
    const proposals = out.proposals.map((p) => toCandidate(run.finder, p));
    const result = await proposeCandidates(tx, proposals, clockOf(deps));
    // D5: a source turned down 90 days ago, or a duplicate of a board since retired, is tried anew.
    await reopenCandidates(
      tx,
      proposals.map((p) => p.key),
      CHECK_REPROPOSE_DAYS,
      clockOf(deps),
    );
    return result;
  });
  run.counts.proposed += r.proposed;
  run.counts.seenAgain += r.seenAgain;
  run.counts.known += r.known;
  run.saved = out.cursor;
}

/** Why the run may not take another step, or null while it may. */
function limitReached<C>(run: Run, plan: Plan<C>, steps: number): StopReason | null {
  if (run.deps.signal?.aborted === true) return 'time';
  const spent = run.meter.spent();
  if (spent !== null) return spent;
  if (plan.maxSteps !== undefined && steps >= plan.maxSteps) return 'done';
  if (run.budget.requests - run.meter.requests < (plan.stepRequests ?? 1)) return 'requests';
  return null;
}

async function steps<C>(run: Run, plan: Plan<C>, ctx: StepContext): Promise<FinderRunSummary> {
  let cursor: C | null;
  try {
    cursor = await plan.start(run.row.cursor, ctx);
  } catch (err) {
    const reason = expectedStop(err);
    if (reason === null) throw err;
    return await stopRun(run, reason);
  }
  if (cursor === null) return await stopRun(run, 'done', 'idle');
  for (let taken = 0; ; taken += 1) {
    const limit = limitReached(run, plan, taken);
    if (limit !== null) return await stopRun(run, limit);
    let out: FinderStep<C>;
    try {
      out = await plan.step(cursor, ctx);
    } catch (err) {
      const reason = expectedStop(err);
      if (reason === null) throw err;
      return await stopRun(run, reason);
    }
    await saveStep(run, out);
    cursor = out.cursor;
    if (out.done) return await stopRun(run, 'done');
  }
}

async function drive<C>(
  deps: SourceFinderDeps,
  finder: FinderName,
  plan: Plan<C>,
): Promise<FinderRunSummary> {
  const budget = deps.budgets?.[finder] ?? FINDER_BUDGETS[finder];
  const leaseSeconds = deps.leaseSeconds ?? CRAWL_LANES.source_finding.leaseSeconds;
  const row = await sys(deps.data, 'start a source finder run', (tx) =>
    startFinderRun(tx, {
      finder,
      worker: deps.worker ?? PROCESS_WORKER,
      leaseSeconds,
      now: clockOf(deps),
    }),
  );
  if (row === null) return summaryOf(finder, 'busy');
  const run: Run = {
    deps,
    finder,
    row,
    budget,
    leaseSeconds,
    meter: new RunMeter(budget, deps.clockMs ?? Date.now),
    counts: { proposed: 0, seenAgain: 0, known: 0 },
    saved: row.cursor,
  };
  const fetcher = meteredFetcher(deps.fetcher, run.meter);
  const ctx: StepContext = {
    fetcher,
    robots: new RobotsCache(fetcher, CRAWLER_PRODUCT_TOKEN),
    signal: deps.signal,
  };
  try {
    return await steps(run, plan, ctx);
  } catch (err) {
    if (err instanceof FinderLeaseLost) return summaryOf(finder, 'lease_lost', run);
    // Anything unforeseen: close the run so the finder is not held until its lease ends.
    await stopRun(run, 'error').catch(() => undefined);
    throw err;
  }
}

/**
 * The index finder: one request a step against Common Crawl's URL index. Daily while a crawl is
 * being read; once it is read to the end, a new crawl is looked for weekly, with no request between.
 */
export function runCommonCrawlFinder(deps: SourceFinderDeps): Promise<FinderRunSummary> {
  return drive<CommonCrawlCursor>(deps, 'common_crawl', {
    start: async (stored, ctx) => {
      if (isCommonCrawlCursor(stored) && stored.done) {
        const done = await sys(deps.data, 'read the last finished index pass', (tx) =>
          lastFinderDone(tx, 'common_crawl'),
        );
        const nowMs = (deps.now?.() ?? new Date()).getTime();
        if (done !== null && nowMs - done.getTime() < COMMON_CRAWL_IDLE_DAYS * 86_400_000) {
          return null;
        }
      }
      return startCursor(stored, await newestCrawl(ctx.fetcher, ctx.signal));
    },
    step: (cursor, ctx) => commonCrawlStep(ctx.fetcher, cursor, ctx.signal),
  });
}

interface HomepageCursor {
  /** The last company looked at (companies.id); null starts from the first. */
  readonly after: string | null;
}

function homepageAfter(stored: unknown): string | null {
  const after = (stored as { after?: unknown } | null)?.after;
  return typeof after === 'string' ? after : null;
}

const COMPANY_BATCH = 50;
/** robots.txt, the homepage and one careers page. */
const HOMEPAGE_REQUESTS = 3;

/**
 * The homepage finder: one company a step, at most three requests each. A site that cannot be
 * read is passed over; the shared budget being down ends the run instead, so no company is skipped
 * unseen.
 */
export function runHomepageFinder(deps: SourceFinderDeps): Promise<FinderRunSummary> {
  const queue: CompanyToScan[] = [];
  const budget = deps.budgets?.homepage ?? FINDER_BUDGETS.homepage;
  return drive<HomepageCursor>(deps, 'homepage', {
    ...(budget.items === undefined ? {} : { maxSteps: budget.items }),
    stepRequests: HOMEPAGE_REQUESTS,
    start: (stored) => Promise.resolve({ after: homepageAfter(stored) }),
    step: async (cursor, ctx) => {
      if (queue.length === 0) {
        queue.push(
          ...(await sys(deps.data, 'read companies without a board', (tx) =>
            companiesWithoutBoard(tx, cursor.after, COMPANY_BATCH),
          )),
        );
      }
      const company = queue.shift();
      // The end of the list: the next run starts again from the first company.
      if (company === undefined) return { proposals: [], cursor: { after: null }, done: true };
      let proposals: FinderProposal[] = [];
      try {
        proposals = await scanHomepage(ctx, company.domain, ctx.signal);
      } catch (err) {
        if (expectedStop(err) !== null || ctx.signal?.aborted === true) throw err;
      }
      return { proposals, cursor: { after: company.id }, done: false };
    },
  });
}

const ADDRESS_BATCH = 500;

/** The posting-link finder: no request at all; it reads addresses already in our data. */
export function runPostingLinkFinder(deps: SourceFinderDeps): Promise<FinderRunSummary> {
  const budget = deps.budgets?.posting_link ?? FINDER_BUDGETS.posting_link;
  return drive<PostingLinkCursor>(deps, 'posting_link', {
    ...(budget.items === undefined
      ? {}
      : { maxSteps: Math.max(1, Math.floor(budget.items / ADDRESS_BATCH)) }),
    stepRequests: 0,
    start: (stored) =>
      Promise.resolve(
        isPostingLinkCursor(stored) ? stored : { job: null, page: null, pageAt: null },
      ),
    step: async (cursor) => {
      const postings = await sys(deps.data, 'read feed posting addresses', (tx) =>
        feedPostingAddresses(tx, cursor.job, ADDRESS_BATCH),
      );
      const lastJob = postings.at(-1);
      if (lastJob !== undefined) {
        return {
          proposals: postings.flatMap((p) => proposalOfFeedAddress(p.url) ?? []),
          cursor: { ...cursor, job: lastJob.id },
          done: false,
        };
      }
      const pages = await sys(deps.data, 'read declined page addresses', (tx) =>
        declinedPageAddresses(
          tx,
          cursor.page === null || cursor.pageAt === null
            ? null
            : { at: cursor.pageAt, id: cursor.page },
          ADDRESS_BATCH,
        ),
      );
      const lastPage = pages.at(-1);
      if (lastPage === undefined) return { proposals: [], cursor, done: true };
      return {
        proposals: pages.flatMap((p) => proposalOfSubmission(p.url) ?? []),
        cursor: { ...cursor, page: lastPage.id, pageAt: lastPage.decidedAt },
        done: false,
      };
    },
  });
}
