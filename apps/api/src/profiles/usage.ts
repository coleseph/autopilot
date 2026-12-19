import {
  companyCooldown,
  companyKeyFrom,
  COMPANY_COOLDOWN_DAYS,
  type RecentApplication,
  type UsageWindow,
} from '@autopilot/core';
import { AppError } from '@autopilot/contracts';
import { applications, jobs, type Tx } from '@autopilot/db';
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

async function lockCompany(tx: Tx, userId: string, key: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`company:${userId}:${key}`}, 0))`,
  );
}

/**
 * The single implementation of the cross-profile company cooldown (docs/design/T-202.md section 7).
 * Call in the same transaction that creates or advances an application: a per-user-company advisory
 * lock serializes concurrent callers so two parallel runs cannot both pass.
 */
export async function assertCompanyCooldown(
  tx: Tx,
  userId: string,
  company: { companyId: string | null; companyName?: string | null },
  now: Date,
): Promise<void> {
  const key = companyKeyFrom(company.companyId, company.companyName ?? null);
  if (key === 'name:') return; // unresolved company: nothing to compare (data-quality gap upstream)
  await lockCompany(tx, userId, key);
  const since = new Date(now.getTime() - COMPANY_COOLDOWN_DAYS * DAY_MS);
  const rows = await tx
    .select({
      id: applications.id,
      state: applications.state,
      createdAt: applications.createdAt,
      submittedAt: applications.submittedAt,
      companyId: jobs.companyId,
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(
      and(
        eq(applications.userId, userId),
        sql`coalesce(${applications.submittedAt}, ${applications.createdAt}) >= ${since}`,
      ),
    );
  const recent: RecentApplication[] = rows.map((r) => ({
    id: r.id,
    companyKey: companyKeyFrom(r.companyId, null),
    state: r.state,
    createdAt: r.createdAt,
    submittedAt: r.submittedAt,
  }));
  const result = companyCooldown(recent, key, now);
  if (!result.allowed) {
    throw new AppError(
      'conflict',
      `You already applied to this company recently; the next application can start after ${result.until.toISOString()}`,
    );
  }
}
