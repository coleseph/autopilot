/**
 * Dedupe, freshness and ghost-risk queries (T-307). Global tables only (`jobs`, `companies`,
 * `job_locations`); run under system scope `discovery`.
 */
import { and, asc, eq, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import { companies, jobLocations, jobs } from './schema/index.js';
import type { Tx } from './tx.js';

/**
 * Closed detection (AC 2): after a successful full refresh of a board, every open job of that
 * board that this refresh did not see is closed. Call it in the same transaction as the upserts,
 * so `now()` is the refresh's own timestamp and seen jobs (last_seen_at = now()) are untouched.
 * Never call it for a refresh that returned nothing: an empty list is indistinguishable from an
 * outage, and closing a whole board on that would empty the queues.
 */
export async function closeUnseenJobs(tx: Tx, boardId: string): Promise<number> {
  const closed = await tx
    .update(jobs)
    .set({ closedAt: sql`now()` })
    .where(and(eq(jobs.boardId, boardId), isNull(jobs.closedAt), lt(jobs.lastSeenAt, sql`now()`)))
    .returning({ id: jobs.id });
  return closed.length;
}

export interface FingerprintCandidate {
  id: string;
  company: string;
  companyDomain: string | null;
  normalizedTitle: string;
  rawLocation: string | null;
  description: string;
  canonicalUrl: string | null;
  postedAt: Date | null;
  firstSeenAt: Date | null;
  locations: Array<{
    city: string | null;
    region: string | null;
    country: string | null;
    kind: string;
  }>;
}

/** Jobs that have been normalized (T-306) but not fingerprinted yet, oldest first. */
export async function listFingerprintCandidates(
  tx: Tx,
  limit: number,
): Promise<FingerprintCandidate[]> {
  const rows = await tx
    .select({
      id: jobs.id,
      company: companies.name,
      companyDomain: companies.domain,
      normalizedTitle: jobs.normalizedTitle,
      rawLocation: jobs.location,
      description: jobs.descriptionText,
      canonicalUrl: jobs.canonicalUrl,
      postedAt: jobs.postedAt,
      firstSeenAt: jobs.firstSeenAt,
    })
    .from(jobs)
    .leftJoin(companies, eq(companies.id, jobs.companyId))
    .where(
      and(
        isNull(jobs.dedupeFingerprint),
        isNotNull(jobs.normalizedTitle),
        isNotNull(jobs.descriptionText),
      ),
    )
    .orderBy(asc(jobs.firstSeenAt), asc(jobs.id))
    .limit(limit);
  const out: FingerprintCandidate[] = [];
  for (const r of rows) {
    const locations = await tx
      .select({
        city: jobLocations.city,
        region: jobLocations.region,
        country: jobLocations.country,
        kind: jobLocations.kind,
      })
      .from(jobLocations)
      .where(eq(jobLocations.jobId, r.id));
    out.push({
      id: r.id,
      company: r.company ?? '',
      companyDomain: r.companyDomain,
      normalizedTitle: r.normalizedTitle ?? '',
      rawLocation: r.rawLocation,
      description: r.description ?? '',
      canonicalUrl: r.canonicalUrl,
      postedAt: r.postedAt,
      firstSeenAt: r.firstSeenAt,
      locations,
    });
  }
  return out;
}

export interface BlockPeer {
  id: string;
  fingerprint: string;
  firstSeenAt: Date | null;
  closedAt: Date | null;
  duplicateOf: string | null;
  repostCount: number;
}

/** Other jobs in the same block (company, title and location). `block` is 16 hex characters. */
export async function findBlockPeers(
  tx: Tx,
  block: string,
  excludeId: string,
): Promise<BlockPeer[]> {
  if (!/^[0-9a-f]{16}$/.test(block)) throw new Error('invalid dedupe block');
  const rows = await tx
    .select({
      id: jobs.id,
      fingerprint: jobs.dedupeFingerprint,
      firstSeenAt: jobs.firstSeenAt,
      closedAt: jobs.closedAt,
      duplicateOf: jobs.duplicateOf,
      repostCount: jobs.repostCount,
    })
    .from(jobs)
    .where(and(sql`left(${jobs.dedupeFingerprint}, 16) = ${block}`, ne(jobs.id, excludeId)))
    .orderBy(asc(jobs.firstSeenAt), asc(jobs.id));
  return rows.flatMap((r) =>
    r.fingerprint === null ? [] : [{ ...r, fingerprint: r.fingerprint }],
  );
}

export interface DedupeResult {
  fingerprint: string;
  duplicateOf: string | null;
  repostCount: number;
  ghostScore: number;
  ghostReasons: string[];
}

export async function applyDedupeResult(tx: Tx, id: string, r: DedupeResult): Promise<void> {
  await tx
    .update(jobs)
    .set({
      dedupeFingerprint: r.fingerprint,
      duplicateOf: r.duplicateOf,
      repostCount: r.repostCount,
      ghostScore: r.ghostScore,
      ghostReasons: r.ghostReasons,
    })
    .where(eq(jobs.id, id));
}

/** Points the given jobs at `canonicalId` (used when an older posting is fingerprinted after newer ones). */
export async function repointDuplicates(
  tx: Tx,
  ids: readonly string[],
  canonicalId: string,
): Promise<void> {
  for (const id of ids) {
    if (id === canonicalId) continue;
    await tx.update(jobs).set({ duplicateOf: canonicalId }).where(eq(jobs.id, id));
  }
}
