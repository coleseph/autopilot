/**
 * Facts the lane policy v2 reads at the send that live in the database (T-956 part 4, design
 * section 6). Loaded inside the send transaction. The caller holds the person's approval row lock
 * (D10), which every send of that person takes first, so the counts of today are read and the
 * `start_submit` event is written as one step. Ids, enums, counts and flags only; nothing here is
 * logged. Anything missing stays at the value that stops the send.
 */
import { sql } from 'drizzle-orm';
import type { Reserver } from '@autopilot/contracts';
import { companyExcludedBy } from './company-exclusions.js';
import type { Tx } from './tx.js';

/** The automatic placer's actor on the `queue` event of an application it reserved. */
export const PLACER_ACTOR = 'worker:placer';

export interface PlacementFacts {
  readonly jobOpen: boolean;
  /** The posting, or the original it is a copy of, is flagged as unsafe. */
  readonly scam: boolean;
  /** The profile excludes the job's company, or the company of the original posting. */
  readonly companyExcluded: boolean;
  /**
   * Who reserved the application: `placer` only when its `queue` event names the placer. Anything
   * else, an application with no `queue` event included, counts as the person's own choice, so a
   * weak fit never skips it (condition 6); the approval's own checks still decide the send.
   */
  readonly reservedBy: Reserver;
  /** The job's board slug in lower case (the terms register's employer key); null without a board. */
  readonly boardSlug: string | null;
  /** `start_submit` events since the start of the UTC day: the person's, and this profile's. */
  readonly sentToday: { readonly user: number; readonly profile: number };
}

/** null when the application is not the user's, or has no job. */
export async function loadPlacementFacts(
  tx: Tx,
  userId: string,
  applicationId: string,
  utcDayStart: Date,
): Promise<PlacementFacts | null> {
  const day = utcDayStart.toISOString();
  const res = await tx.execute<{
    open: boolean;
    scam: boolean;
    excluded: boolean;
    reserver: string | null;
    slug: string | null;
    sent_user: number;
    sent_profile: number;
  }>(sql`
    SELECT (j.closed_at IS NULL) AS open,
           EXISTS (SELECT 1 FROM posting_report_flags f
                    WHERE f.job_id IN (a.job_id, j.duplicate_of)
                      AND (f.flagged_at IS NOT NULL
                           OR (f.auto_flagged_at IS NOT NULL AND f.auto_cleared_at IS NULL))) AS scam,
           ${companyExcludedBy(sql`j.company_id`, sql`pp.excluded_company_ids`)}
             OR ${companyExcludedBy(sql`dj.company_id`, sql`pp.excluded_company_ids`)} AS excluded,
           (SELECT e.actor FROM application_events e
             WHERE e.application_id = a.id AND e.event = 'queue'
             ORDER BY e.created_at, e.id LIMIT 1) AS reserver,
           lower(cb.slug) AS slug,
           (SELECT count(*)::int FROM application_events e
             WHERE e.user_id = a.user_id AND e.event = 'start_submit'
               AND e.created_at >= ${day}) AS sent_user,
           (SELECT count(*)::int FROM application_events e
              JOIN applications o ON o.id = e.application_id
             WHERE e.user_id = a.user_id AND e.event = 'start_submit'
               AND e.created_at >= ${day}
               AND o.profile_id IS NOT DISTINCT FROM a.profile_id) AS sent_profile
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      LEFT JOIN jobs dj ON dj.id = j.duplicate_of
      LEFT JOIN profile_preferences pp ON pp.profile_id = a.profile_id AND pp.user_id = a.user_id
      LEFT JOIN company_boards cb ON cb.id = j.board_id
     WHERE a.id = ${applicationId} AND a.user_id = ${userId}`);
  const r = res.rows[0];
  if (r === undefined) return null;
  return {
    jobOpen: r.open,
    scam: r.scam,
    companyExcluded: r.excluded,
    reservedBy: r.reserver === PLACER_ACTOR ? 'placer' : 'user',
    boardSlug: r.slug,
    sentToday: { user: r.sent_user, profile: r.sent_profile },
  };
}

export interface MatchJobFacts {
  /** The job's board slug in lower case; null without a board. */
  readonly boardSlug: string | null;
  readonly companyId: string | null;
  /** The profile's own exclusion list names the job's company. */
  readonly companyExcluded: boolean;
  /** For a job written in the app: the terms version its employer accepted (T-969). */
  readonly employerTermsVersion: number | null;
}

/** Per job, what the lane policy v2 reads at the match stage beyond the lane context. */
export async function loadMatchJobFacts(
  tx: Tx,
  userId: string,
  profileId: string,
  jobIds: readonly string[],
): Promise<Map<string, MatchJobFacts>> {
  const out = new Map<string, MatchJobFacts>();
  if (jobIds.length === 0) return out;
  const ids = `{${jobIds.join(',')}}`;
  const res = await tx.execute<{
    id: string;
    slug: string | null;
    company_id: string | null;
    excluded: boolean;
    terms: number | null;
  }>(sql`
    SELECT j.id, lower(cb.slug) AS slug, j.company_id,
           coalesce(j.company_id = ANY (pp.excluded_company_ids), false) AS excluded,
           t.terms_version AS terms
      FROM jobs j
      LEFT JOIN company_boards cb ON cb.id = j.board_id
      LEFT JOIN app_in_app_job_terms(${ids}::uuid[]) t ON t.job_id = j.id
      LEFT JOIN profile_preferences pp ON pp.profile_id = ${profileId} AND pp.user_id = ${userId}
     WHERE j.id = ANY (${ids}::uuid[])`);
  for (const r of res.rows)
    out.set(r.id, {
      boardSlug: r.slug,
      companyId: r.company_id,
      companyExcluded: r.excluded,
      employerTermsVersion: r.terms,
    });
  return out;
}

/**
 * Open matches of a profile whose stored placement is not from the current lane policy (T-956
 * part 5): scored, on an open job. The match run adds them to its candidates, so a match that fell
 * out of recall is still placed again and no row keeps an old policy's lane for ever.
 */
export async function staleLaneMatchJobs(
  tx: Tx,
  userId: string,
  profileId: string,
  opts: { readonly currentVersion: string; readonly limit: number },
): Promise<string[]> {
  const res = await tx.execute<{ job_id: string }>(sql`
    SELECT m.job_id
      FROM matches m
      JOIN jobs j ON j.id = m.job_id
     WHERE m.user_id = ${userId} AND m.profile_id = ${profileId}
       AND m.status = 'scored' AND m.policy_version <> ${opts.currentVersion}
       AND j.closed_at IS NULL
     ORDER BY m.id
     LIMIT ${opts.limit}`);
  return res.rows.map((r) => r.job_id);
}
