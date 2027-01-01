/**
 * Facts the lane policy reads (T-310 part 2), loaded inside the caller's user-scoped transaction.
 * Returns ids, enums and counts only. Anything missing stays at the value that lowers the lane:
 * no board means no ATS (Manual), no profile means no context (the caller fails closed).
 */
import {
  resolveAllSettings,
  type Autonomy,
  type EffectiveSettings,
  type JobLaneContext,
  type ProfileLaneContext,
} from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { JOB_ATS_CB_J } from './job-ats.js';
import type { Tx } from './tx.js';

const DAY_MS = 86_400_000;

export interface LaneContextOptions {
  readonly now: Date;
  readonly autoAvailable: boolean;
  /** ATS kinds with a shipped, enabled fill adapter. */
  readonly readyAdapters: ReadonlySet<string>;
}

export interface LaneContext {
  readonly profile: ProfileLaneContext;
  readonly jobs: ReadonlyMap<string, JobLaneContext>;
}

const asAutonomy = (v: string | null): Autonomy | null =>
  v === 'manual' || v === 'one_tap' || v === 'auto' ? v : null;

/** A profile's effective settings (profile, then user default, then system default); null if gone. */
export async function loadProfileSettings(
  tx: Tx,
  userId: string,
  profileId: string,
): Promise<{ settings: EffectiveSettings; ownAutonomy: Autonomy | null } | null> {
  const prof = await tx.execute<{
    autonomy: string | null;
    daily_cap: number | null;
    weekly_cap: number | null;
    fit_threshold: number | null;
    default_autonomy: string | null;
  }>(sql`
    SELECT p.autonomy, p.daily_cap, p.weekly_cap, p.fit_threshold, us.default_autonomy
    FROM profiles p
    LEFT JOIN user_settings us ON us.user_id = p.user_id
    WHERE p.id = ${profileId} AND p.user_id = ${userId} AND p.archived_at IS NULL`);
  const p = prof.rows[0];
  if (p === undefined) return null;
  const settings = resolveAllSettings(
    {
      autonomy: asAutonomy(p.autonomy),
      dailyCap: p.daily_cap,
      weeklyCap: p.weekly_cap,
      fitThreshold: p.fit_threshold,
    },
    { defaultAutonomy: asAutonomy(p.default_autonomy) },
  );
  return { settings, ownAutonomy: asAutonomy(p.autonomy) };
}

export async function loadLaneContext(
  tx: Tx,
  userId: string,
  profileId: string,
  jobIds: readonly string[],
  opts: LaneContextOptions,
): Promise<LaneContext | null> {
  const loaded = await loadProfileSettings(tx, userId, profileId);
  if (loaded === null) return null;
  const { settings } = loaded;
  // "Today" is the UTC day; the Auto cap is a ceiling, so an early reset is never more permissive
  // than the profile's own daily cap allows.
  const dayStart = new Date(Math.floor(opts.now.getTime() / DAY_MS) * DAY_MS);
  const auto = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM applications
    WHERE user_id = ${userId} AND lane = 'auto' AND submitted_at >= ${dayStart.toISOString()}`);

  const jobs = new Map<string, JobLaneContext>();
  if (jobIds.length > 0) {
    const ids = sql.join(
      jobIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const rows = await tx.execute<{
      id: string;
      ats: string | null;
      confirmed: boolean;
      last: string | null;
    }>(sql`
      SELECT j.id, ${JOB_ATS_CB_J} AS ats, (j.board_id IS NULL OR cb.confirmed_via IS NOT NULL) AS confirmed,
             (SELECT max(t.started_at)::text
                FROM attempt_traces t
                JOIN applications a ON a.id = t.application_id
                JOIN jobs j2 ON j2.id = a.job_id
               WHERE t.user_id = ${userId} AND t.challenge_detected
                 AND j.board_id IS NOT NULL AND j2.board_id = j.board_id) AS last
      FROM jobs j
      LEFT JOIN company_boards cb ON cb.id = j.board_id
      WHERE j.id IN (${ids})`);
    for (const r of rows.rows) {
      const kind = r.ats === null ? null : r.ats.toLowerCase();
      const days =
        r.last === null
          ? null
          : Math.max(0, Math.floor((opts.now.getTime() - new Date(r.last).getTime()) / DAY_MS));
      jobs.set(r.id, {
        ats: kind,
        // An in-app job is delivered in the app and needs no adapter (T-969 D3).
        adapterReady: kind === 'autopilot' || (kind !== null && opts.readyAdapters.has(kind)),
        daysSinceChallenge: days,
        companyConfirmed: r.confirmed,
      });
    }
  }
  return {
    profile: {
      settings,
      autoConfirmedOnProfile: loaded.ownAutonomy === 'auto',
      autoSubmittedToday: auto.rows[0]?.n ?? 0,
      autoAvailable: opts.autoAvailable,
    },
    jobs,
  };
}
