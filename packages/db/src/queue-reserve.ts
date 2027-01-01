/**
 * Reserving an application for a match: the one implementation of the checks (T-311, T-202
 * section 7, T-821 AC 4, T-952), used by the person's "add" in the queue and by the automatic
 * placer (T-956 part 4). Everything runs in the caller's transaction under `lockUserCaps`, so
 * concurrent reservations of one person are decided one after another.
 *
 * A refusal is a code, never an error: the API turns it into its response, the placer counts it.
 */
import { onUnconfirmedBoard } from './board-visibility.js';
import {
  capAllowance,
  capDecision,
  companyCooldown,
  companyKeyFrom,
  COMPANY_COOLDOWN_DAYS,
  effectiveThreshold,
  type CapDenial,
  type Entitlements,
  type Limits,
  type RecentApplication,
} from '@autopilot/core';
import type { Lane, TraceOrigin } from '@autopilot/contracts';
import { LANE_POLICY_V2_VERSION } from '@autopilot/core';
import { and, eq, sql } from 'drizzle-orm';
import { loadEntitlements } from './billing.js';
import { takesPlaceToday } from './daily-places.js';
import { PLACER_ACTOR } from './placement-facts.js';
import { loadProfileSettings } from './lanes.js';
import {
  applicationForMatch,
  loadQueueMatch,
  loadReservationUsage,
  lockUserCaps,
  reserveQueuedApplication,
} from './queue.js';
import { hasApplicationForRole } from './role.js';
import { applications, jobs } from './schema/index.js';
import type { Tx } from './tx.js';

const DAY_MS = 86_400_000;

async function lockCompany(tx: Tx, userId: string, key: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`company:${userId}:${key}`}, 0))`,
  );
}

/**
 * The single implementation of the cross-profile company cooldown (docs/design/T-202.md section 7).
 * Call in the same transaction that creates or advances an application: a per-user-company advisory
 * lock serializes concurrent callers so two parallel runs cannot both pass. Returns when the next
 * application to this company may start, or null when it may start now.
 */
export async function companyCooldownUntil(
  tx: Tx,
  userId: string,
  company: { companyId: string | null; companyName?: string | null },
  now: Date,
): Promise<Date | null> {
  const key = companyKeyFrom(company.companyId, company.companyName ?? null);
  if (key === 'name:') return null; // unresolved company: nothing to compare (data-quality gap upstream)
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
  return result.allowed ? null : result.until;
}

export type ReserveRefusal =
  | { readonly code: 'not_found' | 'profile_archived' | 'not_in_queue' | 'below_threshold' }
  | { readonly code: 'form_being_read' | 'posting_gone' | 'role_exists' }
  | { readonly code: 'company_cooldown'; readonly until: Date }
  | { readonly code: CapDenial };

export type ReserveResult =
  | {
      readonly ok: true;
      readonly applicationId: string;
      readonly lane: Lane;
      /** False when the match already had its application: nothing was written. */
      readonly created: boolean;
      readonly remaining: { readonly day: number; readonly week: number };
    }
  | { readonly ok: false; readonly refusal: ReserveRefusal };

const planLimits = (e: Entitlements): Limits => ({
  hardDaily: e.dailyCap,
  hardWeekly: e.weeklyCap,
});
const no = (refusal: ReserveRefusal): ReserveResult => ({ ok: false, refusal });

/** Reservations left today and this week under the profile's caps and the plan's limits. */
export async function reservationsLeft(
  tx: Tx,
  userId: string,
  profileId: string,
  caps: { readonly dailyCap: number; readonly weeklyCap: number },
  now: Date,
): Promise<{ day: number; week: number }> {
  const limits = planLimits(await loadEntitlements(tx, userId));
  const usage = await loadReservationUsage(tx, userId, profileId, null, now);
  const left = capAllowance(caps, usage.profile, usage.user, limits);
  return { day: left.day, week: left.week };
}

export async function reserveFromMatch(
  tx: Tx,
  input: {
    readonly userId: string;
    readonly matchId: string;
    /** Who reserves: the person in their queue, or the automatic placer. */
    readonly by: 'user' | 'placer';
    readonly now: Date;
    readonly trace: TraceOrigin;
  },
): Promise<ReserveResult> {
  const { userId, matchId, now } = input;
  await lockUserCaps(tx, userId);
  const match = await loadQueueMatch(tx, userId, matchId);
  if (match === null) return no({ code: 'not_found' });
  if (match.profileArchived) return no({ code: 'profile_archived' });
  const loaded = await loadProfileSettings(tx, userId, match.profileId);
  if (loaded === null) return no({ code: 'not_found' });
  const caps = { dailyCap: loaded.settings.dailyCap, weeklyCap: loaded.settings.weeklyCap };

  const existing = await applicationForMatch(tx, userId, matchId);
  if (existing !== null)
    return {
      ok: true,
      applicationId: existing.id,
      lane: existing.lane ?? 'manual',
      created: false,
      remaining: await reservationsLeft(tx, userId, match.profileId, caps, now),
    };

  if (match.status !== 'scored' || match.fit === null || match.jobClosed)
    return no({ code: 'not_in_queue' });
  if (match.fit < effectiveThreshold(loaded.settings.fitThreshold))
    return no({ code: 'below_threshold' });
  // T-821 AC 4: no application starts on a form the crawl has not read for the stored listing.
  if (match.formState === 'reading') return no({ code: 'form_being_read' });
  if (match.formState === 'gone') return no({ code: 'posting_gone' });
  // The lane on a match is provisional. The person's own reservation never trusts a stored Auto;
  // the placer keeps it. Either way the draft step places again with the form (T-956 part 4), and
  // the send check once more at the click.
  const stored = match.lane ?? 'manual';
  const lane = input.by === 'user' && stored === 'auto' ? 'one_tap' : stored;
  // One application per role (every copy of a posting) across profiles; checked under the cap lock.
  if (await hasApplicationForRole(tx, userId, match.jobId)) return no({ code: 'role_exists' });
  const until = await companyCooldownUntil(
    tx,
    userId,
    { companyId: match.companyId, companyName: match.companyName },
    now,
  );
  if (until !== null) return no({ code: 'company_cooldown', until });
  const usage = await loadReservationUsage(tx, userId, match.profileId, match.boardId, now);
  const decision = capDecision(caps, usage, planLimits(await loadEntitlements(tx, userId)));
  if (!decision.ok) return no({ code: decision.reason });

  const applicationId = await reserveQueuedApplication(tx, {
    userId,
    match,
    lane,
    trace: input.trace,
    ...(input.by === 'placer' ? { actor: PLACER_ACTOR } : {}),
  });
  return { ok: true, applicationId, lane, created: true, remaining: decision.remaining };
}

/**
 * Matches the automatic placer may reserve for one profile (T-956 design section 6): scored,
 * provisionally Auto under lane-v2, at or above `minFit`, on an open job, with no application yet,
 * a match that can be sent as it is before one that first asks the person something (a stored Auto
 * with a reason, such as an unanswered eligibility question), so a waiting question never takes the
 * place of a send; then best first. The company exclusions of the approval are applied here; everything else is checked
 * again by `reserveFromMatch`. A job on a board nobody has confirmed (T-894) is never taken, not
 * even for the person who added the board: they may add it to their queue themselves.
 */
export async function loadPlacerCandidates(
  tx: Tx,
  userId: string,
  profileId: string,
  opts: {
    readonly minFit: number;
    readonly excludedCompanyIds: readonly string[];
    readonly limit: number;
  },
): Promise<string[]> {
  const excluded = `{${opts.excludedCompanyIds.join(',')}}`;
  const res = await tx.execute<{ id: string }>(sql`
    SELECT m.id
      FROM matches m
      JOIN jobs j ON j.id = m.job_id
     WHERE m.user_id = ${userId} AND m.profile_id = ${profileId}
       AND m.status = 'scored' AND m.lane = 'auto' AND m.policy_version = ${LANE_POLICY_V2_VERSION}
       AND m.score >= ${opts.minFit}
       AND j.closed_at IS NULL
       AND (j.company_id IS NULL OR NOT (j.company_id = ANY (${excluded}::uuid[])))
       AND NOT ${onUnconfirmedBoard('j')}
       AND NOT EXISTS (SELECT 1 FROM applications a
                        WHERE a.user_id = m.user_id AND a.match_id = m.id)
     ORDER BY (cardinality(coalesce(m.lane_reasons, '{}')) > 0), m.score DESC, m.id
     LIMIT ${opts.limit}`);
  return res.rows.map((r) => r.id);
}

/**
 * Today's places under the approval's daily limit that are already taken, for the person as a
 * whole (one limit for all their profiles): every application the placer reserved today and every
 * application sent today by any way, the person's own included (T-1010), each counted once. And
 * the placer's own reservations of this profile, for the profile's cap.
 */
export async function placerReservedToday(
  tx: Tx,
  userId: string,
  profileId: string,
  utcDayStart: Date,
): Promise<{ readonly person: number; readonly profile: number }> {
  const placed = sql`EXISTS (SELECT 1 FROM application_events e
                              WHERE e.application_id = a.id AND e.user_id = a.user_id
                                AND e.event = 'queue' AND e.actor = ${PLACER_ACTOR}
                                AND e.created_at >= ${utcDayStart.toISOString()})`;
  const res = await tx.execute<{ person: number; profile: number }>(sql`
    SELECT (count(*) FILTER (WHERE x.placed OR x.taken))::int AS person,
           (count(*) FILTER (WHERE x.placed AND x.profile_id = ${profileId}))::int AS profile
      FROM (SELECT a.profile_id, ${placed} AS placed, ${takesPlaceToday(utcDayStart)} AS taken
              FROM applications a WHERE a.user_id = ${userId}) x`);
  return { person: res.rows[0]?.person ?? 0, profile: res.rows[0]?.profile ?? 0 };
}
