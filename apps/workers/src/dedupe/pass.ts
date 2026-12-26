/**
 * Dedupe pass (T-307): fingerprints newly normalized jobs, links near-identical open postings to
 * the oldest one, counts reposts of closed postings, and scores ghost risk. It only reads and
 * writes global job rows (system scope `discovery`).
 */
import {
  applyDedupeResult,
  findBlockPeers,
  listFingerprintCandidates,
  lockRoots,
  placeJobInRole,
  repointDuplicates,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { checkApplyUrl } from './apply-url.js';
import { fingerprint, sameJob, type LocationPart } from './fingerprint.js';
import { ghostScore } from './ghost.js';

import { currentOrigin } from '@autopilot/observability';
export interface DedupeSummary {
  fingerprinted: number;
  duplicates: number;
  reposts: number;
}

const KINDS = new Set(['onsite', 'hybrid', 'remote']);

type Candidate = Awaited<ReturnType<typeof listFingerprintCandidates>>[number];

interface PeerLink {
  duplicateOf: string | null;
  repointedIds: string[];
  repostCount: number;
}

/**
 * Finds the job's peers and links it to the canonical open one, or repoints them at it when it is
 * older. T-961: the roots involved are locked first, before any `duplicate_of` row is written, in
 * the same order the role backfill locks them, so the two can never wait on each other in a circle.
 */
async function linkPeers(
  tx: Tx,
  job: Candidate,
  block: string,
  value: string,
  now: Date,
): Promise<PeerLink> {
  const peers = (await findBlockPeers(tx, block, job.id)).filter((p) =>
    sameJob(value, p.fingerprint),
  );
  const born = job.firstSeenAt?.getTime() ?? now.getTime();
  // Open peers are the same live posting listed twice; closed ones that ended before this
  // one appeared mean the posting was republished.
  const open = peers.filter((p) => p.closedAt === null);
  const earlierClosed = peers.filter((p) => p.closedAt !== null && p.closedAt.getTime() <= born);
  const repostCount =
    earlierClosed.length === 0 ? 0 : Math.max(...earlierClosed.map((p) => p.repostCount)) + 1;
  const canonicalPeer = open.find((p) => p.duplicateOf === null) ?? open[0];
  const olderPeer = canonicalPeer && (canonicalPeer.firstSeenAt?.getTime() ?? 0) <= born;
  const duplicateOf =
    canonicalPeer && olderPeer ? (canonicalPeer.duplicateOf ?? canonicalPeer.id) : null;
  const repointedIds = !duplicateOf && open.length > 0 ? open.map((p) => p.id) : [];
  await lockRoots(tx, [job.id, ...(duplicateOf === null ? [] : [duplicateOf]), ...repointedIds]);
  if (repointedIds.length > 0) await repointDuplicates(tx, repointedIds, job.id);
  return { duplicateOf, repointedIds, repostCount };
}

/** Fingerprints one job, links it to the same posting if one is open, and scores how ghostly it looks. */
async function dedupeOne(
  tx: Tx,
  job: Candidate,
  now: Date,
  summary: DedupeSummary,
  traceId: string,
): Promise<void> {
  const locations: LocationPart[] = job.locations.map((l) => ({
    city: l.city,
    region: l.region,
    country: l.country,
    kind: KINDS.has(l.kind) ? (l.kind as LocationPart['kind']) : null,
  }));
  const fp = fingerprint({
    company: job.company,
    normalizedTitle: job.normalizedTitle,
    locations,
    rawLocation: job.rawLocation,
    description: job.description,
  });
  const link = await linkPeers(tx, job, fp.block, fp.value, now);
  const { duplicateOf, repointedIds, repostCount } = link;

  const url = checkApplyUrl(job.canonicalUrl ?? '', job.companyDomain);
  const ghost = ghostScore({
    now,
    postedAt: job.postedAt,
    firstSeenAt: job.firstSeenAt,
    repostCount,
    descriptionLength: job.description.length,
    applyUrlTrusted: url.trusted,
    reportCount: 0,
  });
  await applyDedupeResult(tx, job.id, {
    fingerprint: fp.value,
    duplicateOf,
    repostCount,
    ghostScore: ghost.score,
    ghostReasons: ghost.reasons,
  });
  // T-961: the role follows the group, in the same transaction (design D2).
  await placeJobInRole(tx, {
    jobId: job.id,
    previousDuplicateOf: job.duplicateOf,
    duplicateOf,
    repointedIds,
    traceId,
  });
  summary.fingerprinted += 1;
  if (duplicateOf !== null) summary.duplicates += 1;
  if (repostCount > 0) summary.reposts += 1;
}

export async function runDedupePass(
  data: DataAccess,
  options: { limit?: number; now?: () => Date } = {},
): Promise<DedupeSummary> {
  const now = options.now?.() ?? new Date();
  const summary: DedupeSummary = { fingerprinted: 0, duplicates: 0, reposts: 0 };
  const trace = currentOrigin();
  await data.withSystemTx(
    {
      scope: 'discovery',
      reason: 'dedupe and ghost-score jobs',
      trace,
    },
    async (tx: Tx) => {
      const candidates = await listFingerprintCandidates(tx, options.limit ?? 200);
      for (const job of candidates) await dedupeOne(tx, job, now, summary, trace.traceId);
    },
  );
  return summary;
}
