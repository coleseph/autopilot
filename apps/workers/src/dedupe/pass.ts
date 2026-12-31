/**
 * Dedupe pass (T-307): fingerprints newly normalized jobs, links near-identical open postings to
 * the oldest one, counts reposts of closed postings, scores ghost risk and puts each job into its
 * role with a search row (T-961). It only reads and writes global job rows (system scope
 * `discovery`).
 *
 * T-824: the pass runs until nothing is waiting. A unit is a few hundred jobs of whole companies in
 * one transaction with a fixed number of statements; the comparison itself happens in memory. The
 * company's lock keeps a second worker off the same company, so two copies that arrive together are
 * always seen by one of them.
 */
import {
  applyDedupeResults,
  findBlockPeers,
  listRolesWaiting,
  lockForRoles,
  lockRoots,
  placeJobsInRoles,
  releaseCopies,
  repointDuplicates,
  tryCompanyLocks,
  type BlockPeer,
  type CompanyWork,
  type DataAccess,
  type DedupeResult,
  type FingerprintCandidate,
  type Placement,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { breathe, drain, halves, keyedTurns } from '../processing/drain.js';
import { checkApplyUrl } from './apply-url.js';
import {
  companyKey,
  fingerprint,
  sameJob,
  type Fingerprint,
  type LocationPart,
} from './fingerprint.js';
import { ghostScore } from './ghost.js';

export interface DedupeSummary {
  fingerprinted: number;
  duplicates: number;
  reposts: number;
  /** Jobs that failed on their own and were left for a later run. */
  setAside: number;
  lastError?: unknown;
  /** False when the time ran out with jobs still waiting. */
  drained: boolean;
}

export interface DedupeOptions {
  /** Jobs listed at most in this run; default: until none waits. */
  readonly limit?: number;
  readonly now?: () => Date;
  readonly unit?: number;
  readonly width?: number;
  readonly budgetMs?: number;
  readonly signal?: AbortSignal;
}

/** Jobs in one transaction: small enough that the crawl never waits long for a row. */
const UNIT = 250;
const WINDOW = 10_000;
const DEFAULT_WIDTH = 2;

const KINDS = new Set(['onsite', 'hybrid', 'remote']);

function fingerprintOf(job: FingerprintCandidate): Fingerprint {
  const locations: LocationPart[] = job.locations.map((l) => ({
    city: l.city,
    region: l.region,
    country: l.country,
    kind: KINDS.has(l.kind) ? (l.kind as LocationPart['kind']) : null,
  }));
  return fingerprint({
    company: job.company,
    normalizedTitle: job.normalizedTitle,
    locations,
    rawLocation: job.rawLocation,
    description: job.description,
  });
}

interface PeerLink {
  duplicateOf: string | null;
  repointedIds: string[];
  repostCount: number;
}

/** Links the job to the canonical open copy, or takes over the copies when it is older. */
function linkPeers(
  job: FingerprintCandidate,
  value: string,
  block: readonly BlockPeer[],
  now: Date,
): PeerLink {
  const peers = block.filter((p) => p.id !== job.id && sameJob(value, p.fingerprint));
  const born = job.firstSeenAt?.getTime() ?? now.getTime();
  // Open peers are the same live posting listed twice; closed ones that ended before this
  // one appeared mean the posting was republished.
  const open = peers.filter((p) => p.closedAt === null);
  const earlierClosed = peers.filter((p) => p.closedAt !== null && p.closedAt.getTime() <= born);
  const repostCount =
    earlierClosed.length === 0 ? 0 : Math.max(...earlierClosed.map((p) => p.repostCount)) + 1;
  // The job's own copies already point at it: following one back would make it a copy of itself.
  const others = open.filter((p) => p.duplicateOf !== job.id);
  const canonicalPeer = others.find((p) => p.duplicateOf === null) ?? others[0];
  const olderPeer = canonicalPeer && (canonicalPeer.firstSeenAt?.getTime() ?? 0) <= born;
  const duplicateOf =
    canonicalPeer && olderPeer ? (canonicalPeer.duplicateOf ?? canonicalPeer.id) : null;
  if (duplicateOf !== null || open.length === 0)
    return { duplicateOf, repointedIds: [], repostCount };
  // An original that becomes a copy brings its own copies along: a link always names the root.
  const moving = new Set(open.map((p) => p.id));
  const along = block.filter((p) => p.id !== job.id && moving.has(p.duplicateOf ?? ''));
  return {
    duplicateOf,
    repointedIds: [...new Set([...moving, ...along.map((p) => p.id)])],
    repostCount,
  };
}

const seenAt = (d: Date | null): number => d?.getTime() ?? Number.POSITIVE_INFINITY;

/** Keeps a block oldest first, as `findBlockPeers` returns it. */
function addPeer(block: BlockPeer[], peer: BlockPeer): void {
  const at = block.findIndex(
    (p) =>
      seenAt(p.firstSeenAt) > seenAt(peer.firstSeenAt) ||
      (seenAt(p.firstSeenAt) === seenAt(peer.firstSeenAt) && p.id > peer.id),
  );
  if (at === -1) block.push(peer);
  else block.splice(at, 0, peer);
}

interface Compared {
  results: DedupeResult[];
  /** Jobs outside this unit that now point at one of it. */
  repointed: Map<string, string>;
  placements: Placement[];
}

/** Compares the jobs one after another, oldest first, each with what the ones before it became. */
function compare(
  jobs: readonly { job: FingerprintCandidate; fp: Fingerprint }[],
  blocks: ReadonlyMap<string, BlockPeer[]>,
  now: Date,
): Compared {
  const results = new Map<string, DedupeResult>();
  const repointed = new Map<string, string>();
  const placements: Placement[] = [];
  for (const { job, fp } of jobs) {
    const block = blocks.get(fp.block) ?? [];
    const link = linkPeers(job, fp.value, block, now);
    for (const peer of block)
      if (link.repointedIds.includes(peer.id)) {
        peer.duplicateOf = job.id;
        const mine = results.get(peer.id);
        if (mine === undefined) repointed.set(peer.id, job.id);
        else mine.duplicateOf = job.id;
      }
    const ghost = ghostScore({
      now,
      postedAt: job.postedAt,
      firstSeenAt: job.firstSeenAt,
      repostCount: link.repostCount,
      descriptionLength: job.description.length,
      applyUrlTrusted: checkApplyUrl(job.canonicalUrl ?? '', job.companyDomain).trusted,
      reportCount: 0,
    });
    results.set(job.id, {
      id: job.id,
      fingerprint: fp.value,
      duplicateOf: link.duplicateOf,
      repostCount: link.repostCount,
      ghostScore: ghost.score,
      ghostReasons: [...ghost.reasons],
    });
    placements.push({
      jobId: job.id,
      previousDuplicateOf: job.duplicateOf,
      duplicateOf: link.duplicateOf,
      repointedIds: link.repointedIds,
    });
    addPeer(block, {
      id: job.id,
      fingerprint: fp.value,
      firstSeenAt: job.firstSeenAt,
      closedAt: job.closedAt,
      duplicateOf: link.duplicateOf,
      repostCount: link.repostCount,
    });
  }
  return { results: [...results.values()], repointed, placements };
}

type Unit = readonly CompanyWork[];

async function dedupeUnit(tx: Tx, unit: Unit, now: Date): Promise<readonly DedupeResult[]> {
  const free = await tryCompanyLocks(
    tx,
    unit.map((w) => companyKey(w.company)),
  );
  const ids = unit.filter((w) => free.has(companyKey(w.company))).flatMap((w) => w.jobIds);
  if (ids.length === 0) return [];
  await lockRoots(tx, ids);
  const listed = await lockForRoles(tx, ids);
  if (listed.length === 0) return [];
  // The copies come after every original, so an original that did not move keeps its role.
  const copies = await releaseCopies(
    tx,
    listed.map((j) => j.id),
  );
  const jobs = [...listed, ...(copies.length === 0 ? [] : await lockForRoles(tx, copies))];
  const read: { job: FingerprintCandidate; fp: Fingerprint }[] = [];
  for (const [i, job] of jobs.entries()) {
    if (i % 25 === 24) await breathe();
    read.push({ job, fp: fingerprintOf(job) });
  }
  const names = [...new Set(read.map((r) => r.fp.block))];
  const found = await findBlockPeers(tx, names);
  const blocks = new Map(names.map((b) => [b, found.get(b) ?? []]));
  const { results, repointed, placements } = compare(read, blocks, now);
  // T-961: every root involved is locked before any `duplicate_of` is written, as the role backfill
  // does, so the two never act on one group at once.
  await lockRoots(
    tx,
    placements.flatMap((p) => [
      ...(p.duplicateOf === null ? [] : [p.duplicateOf]),
      ...p.repointedIds,
    ]),
  );
  await applyDedupeResults(tx, results);
  await repointDuplicates(tx, repointed);
  // T-961: the role follows the group, in the same transaction (design D2).
  await placeJobsInRoles(tx, placements, {
    reason: 'dedupe',
    traceId: currentOrigin().traceId,
  });
  const waited = new Set(listed.map((j) => j.id));
  return results.filter((r) => waited.has(r.id));
}

/** Whole companies together, up to `size` jobs; a company larger than that takes several units. */
function unitsOf(work: readonly CompanyWork[], size: number): Unit[] {
  const units: CompanyWork[][] = [];
  let open: CompanyWork[] = [];
  let count = 0;
  for (const w of work)
    for (let i = 0; i < w.jobIds.length; i += size) {
      const jobIds = w.jobIds.slice(i, i + size);
      if (count > 0 && count + jobIds.length > size) {
        units.push(open);
        open = [];
        count = 0;
      }
      open.push({ company: w.company, jobIds });
      count += jobIds.length;
    }
  if (count > 0) units.push(open);
  return units;
}

function splitUnit(unit: Unit): readonly Unit[] | null {
  if (unit.length > 1) return halves(unit);
  const [only] = unit;
  const ids = only === undefined ? null : halves(only.jobIds);
  return only === undefined || ids === null
    ? null
    : ids.map((jobIds) => [{ company: only.company, jobIds }]);
}

export async function runDedupePass(
  data: DataAccess,
  options: DedupeOptions = {},
): Promise<DedupeSummary> {
  const summary: DedupeSummary = {
    fingerprinted: 0,
    duplicates: 0,
    reposts: 0,
    setAside: 0,
    drained: true,
  };
  const sys = <T>(reason: string, fn: (tx: Tx) => Promise<T>) =>
    data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn);
  const aside = new Set<string>();
  const inTurn = keyedTurns();
  let left = options.limit ?? Number.POSITIVE_INFINITY;
  const s = await drain<Unit>({
    list: async () => {
      if (left <= 0) return [];
      const work = await sys('list jobs to dedupe', (tx) =>
        // The ones set aside are still waiting: look past them.
        listRolesWaiting(tx, Math.min(WINDOW, left) + aside.size),
      );
      const fresh = work.map((w) => ({ ...w, jobIds: w.jobIds.filter((id) => !aside.has(id)) }));
      left -= fresh.reduce((n, w) => n + w.jobIds.length, 0);
      return unitsOf(fresh, options.unit ?? UNIT);
    },
    process: async (unit) => {
      // A company larger than a unit: its units go one after another, the lock would refuse them.
      const results = await inTurn([...new Set(unit.map((w) => companyKey(w.company)))], () =>
        sys('dedupe and ghost-score jobs', (tx) =>
          dedupeUnit(tx, unit, options.now?.() ?? new Date()),
        ),
      );
      summary.duplicates += results.filter((r) => r.duplicateOf !== null).length;
      summary.reposts += results.filter((r) => r.repostCount > 0).length;
      return results.length;
    },
    split: splitUnit,
    setAside: (unit) => {
      for (const w of unit) for (const id of w.jobIds) aside.add(id);
      return Promise.resolve();
    },
    width: options.width ?? DEFAULT_WIDTH,
    budgetMs: options.budgetMs ?? 5 * 60_000,
    signal: options.signal,
  });
  return {
    ...summary,
    fingerprinted: s.done,
    setAside: s.setAside,
    lastError: s.lastError,
    drained: s.drained,
  };
}
