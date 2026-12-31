import type { UsageWindow } from '@autopilot/core';
import { AppError } from '@autopilot/contracts';
import { applications, companyCooldownUntil, type Tx } from '@autopilot/db';
import { and, eq, gte, isNotNull, sql } from 'drizzle-orm';

const DAY_MS = 86_400_000;

/** Submitted applications in the rolling day and week, for the user (summed across profiles) and one profile. */
export async function loadCapUsage(
  tx: Tx,
  userId: string,
  profileId: string,
  now: Date,
): Promise<{ user: UsageWindow; profile: UsageWindow }> {
  const dayStart = new Date(now.getTime() - DAY_MS);
  const weekStart = new Date(now.getTime() - 7 * DAY_MS);
  const rows = await tx
    .select({
      profileId: applications.profileId,
      day: sql<number>`count(*) filter (where ${applications.submittedAt} >= ${dayStart})::int`,
      week: sql<number>`count(*)::int`,
    })
    .from(applications)
    .where(
      and(
        eq(applications.userId, userId),
        isNotNull(applications.submittedAt),
        gte(applications.submittedAt, weekStart),
      ),
    )
    .groupBy(applications.profileId);
  const user = { day: 0, week: 0 };
  const profile = { day: 0, week: 0 };
  for (const r of rows) {
    user.day += r.day;
    user.week += r.week;
    if (r.profileId === profileId) {
      profile.day = r.day;
      profile.week = r.week;
    }
  }
  return { user, profile };
}

/**
 * The cross-profile company cooldown (docs/design/T-202.md section 7) as an API refusal. The one
 * implementation is `companyCooldownUntil` in @autopilot/db, shared with the queue reservation.
 */
export async function assertCompanyCooldown(
  tx: Tx,
  userId: string,
  company: { companyId: string | null; companyName?: string | null },
  now: Date,
): Promise<void> {
  const until = await companyCooldownUntil(tx, userId, company, now);
  if (until !== null) throw cooldownRefusal(until);
}

export function cooldownRefusal(until: Date): AppError {
  return new AppError(
    'conflict',
    `You already applied to this company recently; the next application can start after ${until.toISOString()}`,
  );
}
