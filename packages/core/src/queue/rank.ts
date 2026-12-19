/**
 * Ranked queue (T-311). Pure ordering over a profile's scored matches: strength first (fit ×
 * timing, with materials neutral and no warm path until those exist), then a per-company diversity
 * limit, with every job held back given a reason so skips and holds can be tuned later.
 */
import { FIT_THRESHOLD_FLOOR } from '../profiles/limits.js';
import { applicationStrength, type Strength } from '../scoring/strength.js';
import type { Lane } from '@autopilot/contracts';

/** At most this many jobs from one company in a profile's queue; only one can be applied to per week. */
export const QUEUE_MAX_PER_COMPANY = 2;

export interface QueueCandidate {
  readonly matchId: string;
  readonly jobId: string;
  /** `companyKeyFrom(companyId, companyName)`. */
  readonly companyKey: string;
  readonly fit: number;
  readonly daysSincePosting: number | null;
  readonly lane: Lane | null;
  /** The company is inside the 7-day cooldown for this user (any profile). */
  readonly companyCoolingDown: boolean;
}

export type HoldReason = 'below_threshold' | 'company_cooldown' | 'company_diversity' | 'no_lane';

export interface QueueItem extends QueueCandidate {
  readonly strength: Strength;
}

export interface RankedQueue {
  readonly items: readonly QueueItem[];
  readonly held: readonly { readonly matchId: string; readonly reason: HoldReason }[];
}

/** The threshold the queue applies: the profile's, never below the floor. */
export function effectiveThreshold(profileThreshold: number): number {
  return Math.max(FIT_THRESHOLD_FLOOR, profileThreshold);
}

export function rankQueue(
  candidates: readonly QueueCandidate[],
  opts: { readonly fitThreshold: number; readonly limit: number },
): RankedQueue {
  const threshold = effectiveThreshold(opts.fitThreshold);
  const held: { matchId: string; reason: HoldReason }[] = [];
  const scored: QueueItem[] = [];
  for (const c of candidates) {
    if (c.lane === null) held.push({ matchId: c.matchId, reason: 'no_lane' });
    else if (c.fit < threshold) held.push({ matchId: c.matchId, reason: 'below_threshold' });
    else if (c.companyCoolingDown) held.push({ matchId: c.matchId, reason: 'company_cooldown' });
    else
      scored.push({
        ...c,
        strength: applicationStrength({
          fit: c.fit,
          materials: null,
          daysSincePosting: c.daysSincePosting,
          warmPath: false,
        }),
      });
  }
  scored.sort(
    (a, b) =>
      b.strength.score - a.strength.score ||
      b.fit - a.fit ||
      (a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0),
  );
  const perCompany = new Map<string, number>();
  const items: QueueItem[] = [];
  for (const s of scored) {
    const n = perCompany.get(s.companyKey) ?? 0;
    if (n >= QUEUE_MAX_PER_COMPANY) {
      held.push({ matchId: s.matchId, reason: 'company_diversity' });
      continue;
    }
    perCompany.set(s.companyKey, n + 1);
    if (items.length < opts.limit) items.push(s);
  }
  return { items, held };
}
