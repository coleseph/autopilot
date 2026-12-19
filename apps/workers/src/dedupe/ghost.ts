/**
 * Ghost-risk score (T-307, TM-DSC-02): how likely a posting is stale, a repost kept alive to
 * collect resumes, or a scam. Deterministic and explainable: every point comes from a named
 * signal, and the reasons are what the UI shows next to the badge (0 = looks live, 1 = avoid).
 */
export type GhostReason =
  | 'age_45d'
  | 'age_90d'
  | 'age_180d'
  | 'reposted'
  | 'reposted_often'
  | 'thin_description'
  | 'untrusted_apply_url'
  | 'reported';

export interface GhostSignals {
  now: Date;
  /** Posted date from the board, else first time we saw it. */
  postedAt: Date | null;
  firstSeenAt: Date | null;
  repostCount: number;
  descriptionLength: number;
  applyUrlTrusted: boolean;
  /** Users who reported this posting (the report path in the UI). */
  reportCount: number;
}

export interface GhostResult {
  score: number;
  reasons: GhostReason[];
}

const DAY_MS = 86_400_000;

export function ghostScore(s: GhostSignals): GhostResult {
  const reasons: GhostReason[] = [];
  let score = 0;
  const born = s.postedAt ?? s.firstSeenAt;
  if (born !== null) {
    const days = (s.now.getTime() - born.getTime()) / DAY_MS;
    if (days >= 180) {
      score += 0.45;
      reasons.push('age_180d');
    } else if (days >= 90) {
      score += 0.3;
      reasons.push('age_90d');
    } else if (days >= 45) {
      score += 0.15;
      reasons.push('age_45d');
    }
  }
  if (s.repostCount >= 2) {
    score += 0.3;
    reasons.push('reposted_often');
  } else if (s.repostCount === 1) {
    score += 0.15;
    reasons.push('reposted');
  }
  if (s.descriptionLength < 200) {
    score += 0.1;
    reasons.push('thin_description');
  }
  if (s.reportCount >= 3) {
    score += 0.3;
    reasons.push('reported');
  }
  if (!s.applyUrlTrusted) {
    // A link off the ATS and the company's own domain is a scam signal, not just staleness.
    score = Math.max(score + 0.5, 0.8);
    reasons.push('untrusted_apply_url');
  }
  return { score: Math.round(Math.min(score, 1) * 100) / 100, reasons };
}
