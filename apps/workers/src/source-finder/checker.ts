/**
 * The checker's run (T-971 D4, D5): up to 50 proposed candidates, each through the five steps, each
 * decided in its own fenced transaction. A candidate that fails a step gets its reason and never
 * becomes a board (AC 2); one that passes becomes a board that is due now, so its first crawl
 * happens in the board's normal lane, under its normal budget. Network work happens outside any
 * transaction. This module reads a listing only to count it: it holds no way to store a posting.
 */
import {
  acceptCandidate,
  claimCandidates,
  duplicateCandidate,
  jobsOfHintedBoards,
  rejectCandidate,
  releaseCandidate,
  retryCandidate,
  type CandidateClaim,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { proposeBoardMoves, settleBoardMoves } from './board-moves.js';
import { confirmAcceptedBoard } from './confirm.js';
import {
  boardCompanyName,
  CHECK_BATCH,
  CHECK_RETRY_DAYS,
  checkCandidate,
  CRAWLER_PRODUCT_TOKEN,
  jobFingerprint,
  normalizeCompanyName,
  registrableDomain,
  RobotsCache,
  sameJobs,
  type CheckVerdict,
  type ConnectorRegistry,
  type Fetcher,
} from '@autopilot/sources';

export interface SourceCheckerDeps {
  readonly data: DataAccess;
  readonly fetcher: Fetcher;
  readonly registry: ConnectorRegistry;
  /** The time SQL sees; absent means the database's own. Tests pass a simulated clock's. */
  readonly now?: () => Date;
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

export interface CheckerSummary {
  readonly checked: number;
  readonly accepted: number;
  /** Of the accepted: boards a registry company's own front page links to (T-894 `domain_link`). */
  readonly confirmed: number;
  readonly rejected: number;
  readonly duplicate: number;
  readonly retried: number;
  /** Given back unchecked: the shared budget was down or the run was stopped. */
  readonly released: number;
}

function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn);
}

type Outcome = 'accepted' | 'confirmed' | 'rejected' | 'duplicate' | 'retried' | 'lost';
type Live = Extract<CheckVerdict, { kind: 'live' }>;

/** A hint is a domain when it has a dot and no space; anything else is a name. */
function hintOf(claim: CandidateClaim): { domain: string; normalizedName: string } | null {
  const hint = (claim.companyHint ?? '').trim().toLowerCase();
  if (hint === '') return null;
  const domain = /^[a-z0-9.-]+\.[a-z]{2,}$/u.test(hint) ? hint.replace(/^www\./u, '') : '';
  // The company's own label, not a sub-domain's: `careers.acme.com` is about "acme".
  const name = domain === '' ? hint : ((registrableDomain(domain) ?? domain).split('.')[0] ?? '');
  return { domain, normalizedName: normalizeCompanyName(name) };
}

/**
 * Step 5: is this listing the jobs of a board we know under another address? A live board with the
 * same jobs makes the candidate a duplicate; a retired or failing one makes it that employer's new
 * home. With no hint, or no board of that company, the step is skipped.
 */
async function knownUnderAnotherAddress(
  deps: SourceCheckerDeps,
  claim: CandidateClaim,
  live: Live,
): Promise<{ duplicateOf?: string; movedFrom?: string }> {
  const hint = hintOf(claim);
  // Skipping is safe only because an accepted board enters unconfirmed and hidden (T-894): whoever
  // later shows unconfirmed boards has to come back to this skip first.
  if (hint === null) return {};
  const rows = await sys(deps.data, 'read the jobs of boards a candidate may duplicate', (tx) =>
    jobsOfHintedBoards(tx, { ...hint, exceptKey: claim.key }),
  );
  const boards = new Map<
    string,
    { leaving: boolean; jobs: { title: string; location: string | null }[] }
  >();
  for (const row of rows) {
    const board = boards.get(row.boardId) ?? { leaving: row.leaving, jobs: [] };
    if (row.title !== null) board.jobs.push({ title: row.title, location: row.location });
    boards.set(row.boardId, board);
  }
  let movedFrom: string | undefined;
  for (const [boardId, board] of boards) {
    if (!sameJobs(live.jobs, jobFingerprint(board.jobs))) continue;
    if (!board.leaving) return { duplicateOf: boardId };
    movedFrom ??= boardId;
  }
  return movedFrom === undefined ? {} : { movedFrom };
}

async function decide(
  deps: SourceCheckerDeps & { readonly robots: RobotsCache },
  claim: CandidateClaim,
  verdict: CheckVerdict,
): Promise<Outcome> {
  const now = deps.now?.() ?? null;
  if (verdict.kind === 'rejected') {
    const done = await sys(deps.data, 'reject a source candidate', (tx) =>
      rejectCandidate(tx, claim, verdict.reason, now),
    );
    return done ? 'rejected' : 'lost';
  }
  if (verdict.kind === 'retry') {
    const r = await sys(deps.data, 'retry a source candidate later', (tx) =>
      retryCandidate(tx, claim, verdict.reason, CHECK_RETRY_DAYS, now),
    );
    return r === 'retry' ? 'retried' : r;
  }
  const known = await knownUnderAnotherAddress(deps, claim, verdict);
  if (known.duplicateOf !== undefined) {
    const target = known.duplicateOf;
    const done = await sys(deps.data, 'mark a source candidate as a duplicate', (tx) =>
      duplicateCandidate(tx, claim, target, now),
    );
    return done ? 'duplicate' : 'lost';
  }
  const { source } = verdict;
  const company = boardCompanyName({ slug: source.slug });
  const r = await sys(deps.data, 'accept a source candidate as a board', (tx) =>
    acceptCandidate(
      tx,
      claim,
      {
        ats: source.ats,
        slug: source.slug,
        url: source.url,
        company,
        normalizedName: normalizeCompanyName(company),
        movedFromBoardId: known.movedFrom,
      },
      now,
    ),
  );
  if (r.kind !== 'accepted') return r.kind;
  // The board is in, unconfirmed. Whatever the check says or however it fails, that stands.
  const confirm = await confirmAcceptedBoard(deps, {
    id: r.boardId,
    ats: source.ats,
    slug: source.slug,
  }).catch(() => 'not_confirmed' as const);
  return confirm === 'confirmed' ? 'confirmed' : 'accepted';
}

export async function runSourceChecker(deps: SourceCheckerDeps): Promise<CheckerSummary> {
  const now = (): Date | null => deps.now?.() ?? null;
  await proposeBoardMoves(deps.data, now());
  const claims = await sys(deps.data, 'claim source candidates to check', (tx) =>
    claimCandidates(tx, deps.limit ?? CHECK_BATCH, now()),
  );
  const tally = {
    checked: 0,
    accepted: 0,
    confirmed: 0,
    rejected: 0,
    duplicate: 0,
    retried: 0,
    released: 0,
  };
  // Its own robots.txt cache, so a file read for a check is never the crawl's cached answer.
  const checker = {
    fetcher: deps.fetcher,
    robots: new RobotsCache(deps.fetcher, CRAWLER_PRODUCT_TOKEN),
    registry: deps.registry,
    productToken: CRAWLER_PRODUCT_TOKEN,
  };
  const give = async (claim: CandidateClaim): Promise<void> => {
    await sys(deps.data, 'give a source candidate back', (tx) =>
      releaseCandidate(tx, claim, now()),
    );
    tally.released += 1;
  };
  let stopped = false;
  // What this run has not finished. If the run breaks, these go back at once, not when the
  // claim runs out: a released claim whose candidate was decided after all writes nothing.
  const open = new Set(claims);
  try {
    for (const claim of claims) {
      if (stopped || deps.signal?.aborted === true) {
        await give(claim);
        open.delete(claim);
        continue;
      }
      let verdict: CheckVerdict;
      try {
        verdict = await checkCandidate(checker, claim, deps.signal);
      } catch {
        // The shared budget is down or the run was stopped: nothing was learned. Give this one
        // and the rest back, so the next run starts where this one stopped.
        stopped = true;
        await give(claim);
        open.delete(claim);
        continue;
      }
      const outcome = await decide({ ...deps, robots: checker.robots }, claim, verdict);
      open.delete(claim);
      tally.checked += 1;
      if (outcome === 'confirmed') tally.accepted += 1;
      if (outcome !== 'lost') tally[outcome] += 1;
    }
  } finally {
    for (const claim of open) await give(claim).catch(() => undefined);
  }
  await settleBoardMoves(deps.data);
  return tally;
}
