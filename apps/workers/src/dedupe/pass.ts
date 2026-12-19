/**
 * Dedupe pass (T-307): fingerprints newly normalized jobs, links near-identical open postings to
 * the oldest one, counts reposts of closed postings, and scores ghost risk. It only reads and
 * writes global job rows (system scope `discovery`).
 */
import {
  applyDedupeResult,
  findBlockPeers,
  listFingerprintCandidates,
  repointDuplicates,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { currentTraceId } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';
import { checkApplyUrl } from './apply-url.js';
import { fingerprint, sameJob, type LocationPart } from './fingerprint.js';
import { ghostScore } from './ghost.js';

export interface DedupeSummary {
  fingerprinted: number;
  duplicates: number;
  reposts: number;
}

const KINDS = new Set(['onsite', 'hybrid', 'remote']);

export async function runDedupePass(
  data: DataAccess,
  options: { limit?: number; now?: () => Date } = {},
): Promise<DedupeSummary> {
  const now = options.now?.() ?? new Date();
  const summary: DedupeSummary = { fingerprinted: 0, duplicates: 0, reposts: 0 };
  await data.withSystemTx(
    {
      scope: 'discovery',
      reason: 'dedupe and ghost-score jobs',
      traceId: currentTraceId() ?? randomUUID(),
    },
    async (tx: Tx) => {
      const candidates = await listFingerprintCandidates(tx, options.limit ?? 200);
      for (const job of candidates) {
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
        const peers = (await findBlockPeers(tx, fp.block, job.id)).filter((p) =>
          sameJob(fp.value, p.fingerprint),
        );
        const born = job.firstSeenAt?.getTime() ?? now.getTime();
        // Open peers are the same live posting listed twice; closed ones that ended before this
        // one appeared mean the posting was republished.
        const open = peers.filter((p) => p.closedAt === null);
        const earlierClosed = peers.filter(
          (p) => p.closedAt !== null && p.closedAt.getTime() <= born,
        );
        const repostCount =
          earlierClosed.length === 0 ? 0 : Math.max(...earlierClosed.map((p) => p.repostCount)) + 1;

        let duplicateOf: string | null = null;
        const canonicalPeer = open.find((p) => p.duplicateOf === null) ?? open[0];
        const olderPeer = canonicalPeer && (canonicalPeer.firstSeenAt?.getTime() ?? 0) <= born;
        if (canonicalPeer && olderPeer) duplicateOf = canonicalPeer.duplicateOf ?? canonicalPeer.id;
        else if (open.length > 0)
          await repointDuplicates(
            tx,
            open.map((p) => p.id),
            job.id,
          );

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
        summary.fingerprinted += 1;
        if (duplicateOf !== null) summary.duplicates += 1;
        if (repostCount > 0) summary.reposts += 1;
      }
    },
  );
  return summary;
}
