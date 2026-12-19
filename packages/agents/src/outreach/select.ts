/**
 * Who outreach may look for (T-604 section 3). Pure. A job is a prospect only when it is strong,
 * open, recent and the user has shown intent; strength is computed with the warm path switched off,
 * so finding a contact can never make a job eligible for finding contacts (AB-14).
 */
import { applicationStrength, type MaterialsQuality } from '@autopilot/core';

export const MIN_STRENGTH = 70;
export const MAX_PROSPECT_JOBS = 5;
export const MAX_POSTING_AGE_DAYS = 30;

export interface ProspectJobInput {
  readonly jobId: string;
  readonly companyId: string;
  readonly companyName: string;
  /** `companies.domain`, without scheme. Null when we do not know the company's site. */
  readonly companyDomain: string | null;
  readonly title: string;
  /** Up to five extracted requirement strings (T-308 enrichment); empty when none. */
  readonly requirements: readonly string[];
  readonly matchStatus: 'scored' | 'knocked_out' | 'filtered';
  /** Calibrated fit, 0..100 (T-309). */
  readonly fit: number;
  readonly materials: MaterialsQuality | null;
  readonly postedAt: Date | null;
  readonly isOpen: boolean;
  /** An application exists in any state but withdrawn, or the job is saved. */
  readonly userIntent: boolean;
  /** The user added a contact at this company themselves. */
  readonly hasUserContact: boolean;
  /** This user's agent crawled the company's pages within the cooldown (T-604 9d): no crawl. */
  readonly crawledRecently?: boolean;
}

export interface Prospect {
  readonly jobId: string;
  readonly companyId: string;
  readonly companyName: string;
  readonly companyDomain: string | null;
  readonly title: string;
  readonly requirements: readonly string[];
  readonly strength: number;
  readonly crawledRecently?: boolean;
}

const DAY_MS = 86_400_000;

export function eligibleProspects(
  jobs: readonly ProspectJobInput[],
  now: Date,
): readonly Prospect[] {
  const out: Prospect[] = [];
  for (const j of jobs) {
    if (j.matchStatus !== 'scored' || !j.userIntent || !j.isOpen) continue;
    if (j.postedAt === null) continue;
    const days = Math.max(0, (now.getTime() - j.postedAt.getTime()) / DAY_MS);
    if (days > MAX_POSTING_AGE_DAYS) continue;
    if (j.companyDomain === null && !j.hasUserContact) continue;
    const { score } = applicationStrength({
      fit: j.fit,
      materials: j.materials,
      daysSincePosting: days,
      warmPath: false,
    });
    if (score < MIN_STRENGTH) continue;
    out.push({
      jobId: j.jobId,
      companyId: j.companyId,
      companyName: j.companyName,
      companyDomain: j.companyDomain,
      title: j.title,
      requirements: j.requirements.slice(0, 5),
      strength: score,
      crawledRecently: j.crawledRecently === true,
    });
  }
  return out
    .sort((a, b) => b.strength - a.strength || a.jobId.localeCompare(b.jobId))
    .slice(0, MAX_PROSPECT_JOBS);
}
