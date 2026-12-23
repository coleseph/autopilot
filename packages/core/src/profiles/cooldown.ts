import { COMPANY_COOLDOWN_DAYS } from './limits.js';

/** States that count toward the cross-profile company cooldown (docs/design/T-202.md section 7). */
export const COOLDOWN_COUNTED_STATES = [
  'queued',
  'drafting',
  'drafted',
  'awaiting_review',
  'approved',
  'auto_ready',
  'manual_prep',
  'needs_you',
  'submitting',
  'submitted',
  'failed_retryable',
  'acknowledged',
  'assessment',
  'interview_requested',
  'interviewing',
  'rejected',
  'offer',
  'ghosted',
  'withdrawn',
  'failed_final',
] as const;

/** `withdrawn` and `failed_final` count only when the application was actually submitted. */
export const COUNTED_ONLY_IF_SUBMITTED = ['withdrawn', 'failed_final'] as const;

export interface RecentApplication {
  id: string;
  companyKey: string;
  state: string;
  createdAt: Date;
  submittedAt: Date | null;
}

/** The instant an application started counting toward the cooldown, or null when it does not count. */
export function cooldownAnchor(
  app: Pick<RecentApplication, 'state' | 'createdAt' | 'submittedAt'>,
): Date | null {
  if (!(COOLDOWN_COUNTED_STATES as readonly string[]).includes(app.state)) return null;
  if ((COUNTED_ONLY_IF_SUBMITTED as readonly string[]).includes(app.state) && !app.submittedAt)
    return null;
  return app.submittedAt ?? app.createdAt;
}

export type CooldownResult =
  { allowed: true } | { allowed: false; until: Date; blockingApplicationId: string };

const DAY_MS = 86_400_000;

/** Same company within `days` days blocks, regardless of profile. Day `days` after the anchor is allowed again. */
export function companyCooldown(
  recent: readonly RecentApplication[],
  companyKey: string,
  now: Date,
  days: number = COMPANY_COOLDOWN_DAYS,
): CooldownResult {
  let blocking: { id: string; until: Date } | null = null;
  for (const app of recent) {
    if (app.companyKey !== companyKey) continue;
    const anchor = cooldownAnchor(app);
    if (!anchor) continue;
    const until = new Date(anchor.getTime() + days * DAY_MS);
    if (until.getTime() > now.getTime() && (!blocking || until > blocking.until))
      blocking = { id: app.id, until };
  }
  return blocking
    ? { allowed: false, until: blocking.until, blockingApplicationId: blocking.id }
    : { allowed: true };
}

/** Normalized company key used when `jobs.company_id` is unresolved. */
export function companyKeyFrom(companyId: string | null, companyName: string | null): string {
  if (companyId) return `id:${companyId}`;
  return `name:${(companyName ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()}`;
}
