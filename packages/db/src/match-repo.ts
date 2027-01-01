/**
 * Loads what fit scoring needs and stores its results (T-309 part 2, docs/design/T-309.md).
 *
 * User data (profile, preferences, eligibility answers, experience bank, matches) is read and
 * written in the caller's user-scoped transaction, so RLS applies; every query also filters on
 * `user_id`. Job data is global S0. Nothing here calls a model.
 */
import { statedEmploymentType } from '@autopilot/core';
import type { FitResult, JobFacts, JobPlace, JobRequirement, KnockoutKind } from '@autopilot/core';
import type { Lane, TraceOrigin } from '@autopilot/contracts';
import { sql, type SQL } from 'drizzle-orm';
import { PAY_MAX, PAY_MIN } from './pay.js';
import { InvalidReferenceError } from './experience.js';
import { enqueueOutbox } from './outbox.js';
import { chunks } from './batch.js';
import { boardVisibleTo } from './board-visibility.js';
import { notAutoFlagged } from './posting-auto-flag.js';
import { WORK_MODES, asSeniority } from './seeker-facts.js';
import type { Tx } from './tx.js';

/** `matches.policy_version` until the lane policy (T-310) assigns a lane. */
export const UNASSIGNED_POLICY = 'unassigned';

export {
  eligibilityFrom,
  loadSeekerFacts,
  yearsFromRoles,
  type SeekerLoad,
} from './seeker-facts.js';

/**
 * Open, fully enriched jobs mapped to one of `titleIds`, newest first. A later copy of a posting
 * (`duplicate_of` set, T-952) is never a candidate: the role is matched once, through its first copy. Each title reads its own top
 * `limit` straight off `jobs_title_recall_full_idx` (already in order), and the per-title heads are
 * merged: the work is titles x limit rows, not every job of every title (T-715).
 */
export async function titleCandidates(
  tx: Tx,
  titleIds: readonly string[],
  limit: number,
  userId: string,
): Promise<string[]> {
  if (titleIds.length === 0) return [];
  const ids = sql.join(
    titleIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const res = await tx.execute<{ id: string }>(sql`
    SELECT j.id
    FROM unnest(ARRAY[${ids}]) AS t(title_id)
    CROSS JOIN LATERAL (
      SELECT j2.id, j2.last_seen_at FROM jobs j2
      WHERE j2.title_id = t.title_id AND j2.closed_at IS NULL AND j2.enrich_level = 'full'
        AND j2.duplicate_of IS NULL AND ${notAutoFlagged('j2')}
        AND ${boardVisibleTo('j2', userId)}
      ORDER BY last_seen_at DESC NULLS LAST, id
      LIMIT ${limit}
    ) j
    ORDER BY j.last_seen_at DESC NULLS LAST, j.id
    LIMIT ${limit}`);
  return res.rows.map((r) => r.id);
}

const toDate = (v: string | Date | null): Date | null =>
  v === null ? null : v instanceof Date ? v : new Date(v);

/** The four reads behind one batch of job facts: the jobs, their places, requirements and knockouts. */
async function queryJobFacts(tx: Tx, ids: SQL) {
  const jobs = await tx.execute<{
    id: string;
    company_id: string | null;
    title_id: string | null;
    seniority: string | null;
    remote_type: string | null;
    employment_type: string | null;
    employment_type_source: string | null;
    comp_min: number | null;
    comp_max: number | null;
    comp_currency: string | null;
    posted_at: string | Date | null;
    first_seen_at: string | Date | null;
    closed_at: string | Date | null;
    ghost_score: number | null;
  }>(sql`
    SELECT id, company_id, title_id, seniority, remote_type, employment_type, employment_type_source, ${PAY_MIN} AS comp_min,
           ${PAY_MAX} AS comp_max, comp_currency,
           posted_at, first_seen_at, closed_at, ghost_score
    FROM jobs WHERE id IN (${ids})`);
  const locs = await tx.execute<{
    job_id: string;
    kind: JobPlace['kind'];
    city: string | null;
    region: string | null;
    country: string | null;
    lat: number | null;
    lon: number | null;
  }>(sql`
    SELECT job_id, kind, city, region, country, lat, lon FROM job_locations WHERE job_id IN (${ids})`);
  const reqs = await tx.execute<{
    job_id: string;
    kind: JobRequirement['kind'];
    text: string | null;
    required: boolean;
    years: number | null;
  }>(sql`
    SELECT job_id, kind, text, required, years FROM job_requirements WHERE job_id IN (${ids})
     ORDER BY job_id, kind, text NULLS LAST, required DESC, years NULLS LAST`);
  const kos = await tx.execute<{ job_id: string; kind: KnockoutKind; detail: string | null }>(sql`
    SELECT job_id, kind, detail FROM job_knockouts WHERE job_id IN (${ids})`);
  return { jobs, locs, reqs, kos };
}

/** Scoring inputs for the given jobs (S0). Unknown ids are skipped. */
export async function loadJobFacts(tx: Tx, jobIds: readonly string[]): Promise<JobFacts[]> {
  if (jobIds.length === 0) return [];
  const ids = sql.join(
    jobIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const { jobs, locs, reqs, kos } = await queryJobFacts(tx, ids);

  const group = <T extends { job_id: string }>(rows: readonly T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) m.set(r.job_id, [...(m.get(r.job_id) ?? []), r]);
    return m;
  };
  const L = group(locs.rows);
  const R = group(reqs.rows);
  const K = group(kos.rows);
  const mode = (m: string | null) =>
    m !== null && WORK_MODES.has(m) ? (m as JobFacts['remoteType']) : null;

  return jobs.rows.map((j) => ({
    jobId: j.id,
    companyId: j.company_id,
    titleId: j.title_id,
    seniority: asSeniority(j.seniority),
    remoteType: mode(j.remote_type),
    employmentType: statedEmploymentType(j.employment_type, j.employment_type_source),
    locations: (L.get(j.id) ?? []).map((l) => ({
      kind: l.kind,
      city: l.city,
      region: l.region,
      country: l.country,
      lat: l.lat,
      lon: l.lon,
    })),
    compMin: j.comp_min,
    compMax: j.comp_max,
    compCurrency: j.comp_currency,
    postedAt: toDate(j.posted_at),
    firstSeenAt: toDate(j.first_seen_at),
    closedAt: toDate(j.closed_at),
    ghostScore: j.ghost_score,
    requirements: (R.get(j.id) ?? [])
      .filter((r) => r.text !== null)
      .map((r) => ({ kind: r.kind, text: r.text ?? '', required: r.required, years: r.years })),
    knockouts: (K.get(j.id) ?? []).map((k) => ({ kind: k.kind, detail: k.detail })),
  }));
}

/** Job titles (S0, public posting text) for the rerank prompt. Unknown ids are skipped. */
export async function loadJobTitles(
  tx: Tx,
  jobIds: readonly string[],
): Promise<Map<string, string>> {
  if (jobIds.length === 0) return new Map();
  const ids = sql.join(
    jobIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const rows = await tx.execute<{ id: string; title: string }>(
    sql`SELECT id, title FROM jobs WHERE id IN (${ids})`,
  );
  return new Map(rows.rows.map((r) => [r.id, r.title]));
}

export type ScoredResult = Exclude<FitResult, { status: 'filtered' }>;

/** Drops closed jobs from the profile's matches and checks the profile is the caller's own. */
async function removeClosedMatches(tx: Tx, userId: string, profileId: string): Promise<number> {
  // The FK ignores RLS: the profile must be the caller's own, checked in this transaction.
  // T-705 section 6, in the same statement (T-714 §5 allows two for 500 matches): a closed job
  // leaves the profile's matches on the next run (a skipped one too). The queue already hides it;
  // closed jobs are never recalled, so never re-added. A match an application points to is kept:
  // applications.match_id has no cascade, and the history stays. The delete is scoped to this
  // user and profile, so it touches nothing when the ownership check fails.
  // T-952, in the same statement (the T-714 budget stays at one): a match on a job that is now a
  // copy of another posting folds into the original. What the user did on any copy (a skip, or
  // keeping it, T-852) moves to the original's match, or to the one copy that moves there when the
  // original has none; a copy with an application stays as history, and the application hides
  // the role from the queue.
  const own = await tx.execute<{ own: boolean; removed: number }>(sql`
    WITH removed AS (
      DELETE FROM matches m USING jobs j
       WHERE m.profile_id = ${profileId} AND m.user_id = ${userId}
         AND j.id = m.job_id
         AND (j.closed_at IS NOT NULL OR NOT ${boardVisibleTo('j', userId)})
         AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.match_id = m.id)
      RETURNING 1),
    copies AS (
      SELECT m.id, m.status, m.skip_reason, m.saved_at, j.duplicate_of AS root,
             coalesce(m.skipped_at, m.updated_at) AS skipped_at,
             EXISTS (SELECT 1 FROM matches r WHERE r.profile_id = m.profile_id
                       AND r.user_id = m.user_id AND r.job_id = j.duplicate_of) AS has_root,
             EXISTS (SELECT 1 FROM applications a WHERE a.match_id = m.id) AS applied,
             -- Two copies with no match on the original: one moves, the other folds into it.
             row_number() OVER (
               PARTITION BY j.duplicate_of, EXISTS (SELECT 1 FROM applications a WHERE a.match_id = m.id)
               ORDER BY (m.status = 'skipped') DESC, m.id) AS rn
        -- T-894 D3: a copy of an original the person cannot see is left alone, whole: nothing moves,
        -- folds or carries until they can see it.
        FROM matches m JOIN jobs j ON j.id = m.job_id JOIN jobs rj ON rj.id = j.duplicate_of AND ${boardVisibleTo('rj', userId)}
       WHERE m.profile_id = ${profileId} AND m.user_id = ${userId}),
    -- What the user did on any copy lands on the original's match in one update: two updates of
    -- one row in one statement would lose one of them.
    intent AS (
      SELECT root, bool_or(status = 'skipped') AS skipped,
             (array_agg(skip_reason ORDER BY skipped_at DESC)
               FILTER (WHERE status = 'skipped'))[1] AS skip_reason,
             max(skipped_at) FILTER (WHERE status = 'skipped') AS skipped_at,
             max(saved_at) AS saved_at
        FROM copies GROUP BY root),
    carried AS (
      UPDATE matches r SET
             status = CASE WHEN i.skipped AND r.status = 'scored' THEN 'skipped' ELSE r.status END,
             skip_reason = CASE WHEN i.skipped AND r.status = 'scored' THEN i.skip_reason ELSE r.skip_reason END,
             skipped_at = CASE WHEN i.skipped AND r.status = 'scored' THEN i.skipped_at ELSE r.skipped_at END,
             saved_at = coalesce(r.saved_at, i.saved_at), updated_at = now()
        FROM intent i
       WHERE r.job_id = i.root AND r.profile_id = ${profileId} AND r.user_id = ${userId}
         AND ((i.skipped AND r.status = 'scored') OR (i.saved_at IS NOT NULL AND r.saved_at IS NULL))
      RETURNING 1),
    moved AS (
      UPDATE matches m SET job_id = c.root,
             status = CASE WHEN i.skipped AND m.status = 'scored' THEN 'skipped' ELSE m.status END,
             skip_reason = CASE WHEN i.skipped THEN i.skip_reason ELSE m.skip_reason END,
             skipped_at = CASE WHEN i.skipped THEN i.skipped_at ELSE m.skipped_at END,
             saved_at = coalesce(m.saved_at, i.saved_at), updated_at = now()
        FROM copies c JOIN intent i ON i.root = c.root
       WHERE m.id = c.id AND NOT c.has_root AND NOT c.applied AND c.rn = 1
      RETURNING 1),
    folded AS (
      DELETE FROM matches m USING copies c
       WHERE m.id = c.id AND NOT c.applied AND (c.has_root OR c.rn > 1)
      RETURNING 1)
    SELECT EXISTS (SELECT 1 FROM profiles WHERE id = ${profileId} AND user_id = ${userId}) AS own,
           (SELECT count(*)::int FROM removed) AS removed`);
  if (own.rows[0]?.own !== true) throw new InvalidReferenceError('profile');
  return own.rows[0].removed;
}

/**
 * What is stored of a lane decision: v1 `classifyLane` and v2 `placeApplication` (T-956) both fit.
 */
export interface StoredLane {
  readonly lane: Lane;
  readonly reasons: readonly { readonly code: string }[];
  readonly policyVersion: string;
}

type Scored = { jobId: string; result: ScoredResult; lane: StoredLane };

/** One row per job for the bulk upsert; a job scored twice keeps its last result. */
function matchRows(scored: readonly Scored[]) {
  const byJob = new Map<string, Scored>();
  for (const s of scored) {
    byJob.delete(s.jobId);
    byJob.set(s.jobId, s);
  }
  return [...byJob.values()].map(({ jobId, result: r, lane }) => ({
    job_id: jobId,
    score: r.score,
    components: { ...r.components, raw: r.raw, knockouts: r.knockouts, unknowns: r.unknowns },
    explanation: r.explanation,
    weights_version: r.weightsVersion,
    status: r.status,
    lane: lane.lane,
    lane_reasons: lane.reasons.map((x) => x.code),
    policy_version: lane.policyVersion,
  }));
}

/**
 * Upserts scored matches for one profile, each with its lane decision (T-310): lane, the reason
 * codes and the policy version are written on every insert and update (AC 3). A job that now fails a hard filter keeps its row (history) but is marked `filtered` with
 * the reason and no score, so it drops out of the queue.
 */
export async function saveMatches(
  tx: Tx,
  userId: string,
  profileId: string,
  scored: readonly Scored[],
  filtered: readonly { jobId: string; reason: string; weightsVersion: string }[],
): Promise<{ upserted: number; filteredExisting: number; removedClosed: number }> {
  const removedClosed = await removeClosedMatches(tx, userId, profileId);
  // T-714 §5: one multi-row upsert per 500 matches and one update for the filtered set.
  const rows = matchRows(scored);
  for (const chunk of chunks(rows)) {
    await tx.execute(sql`
      INSERT INTO matches (user_id, profile_id, job_id, score, components, explanation,
                           weights_version, status, lane, lane_reasons, policy_version)
      SELECT ${userId}::uuid, ${profileId}::uuid, r.job_id, r.score, r.components, r.explanation,
             r.weights_version, r.status, r.lane, r.lane_reasons, r.policy_version
        FROM jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb) AS r(
               job_id uuid, score double precision, components jsonb, explanation text,
               weights_version text, status text, lane text, lane_reasons text[],
               policy_version text)
        -- T-952: only the first copy of a posting is matched.
        WHERE NOT EXISTS (SELECT 1 FROM jobs d WHERE d.id = r.job_id AND d.duplicate_of IS NOT NULL)
        -- T-894 D3: the gate that matters. No match, so no queue, draft or application, for a job on
        -- an unconfirmed board that this person did not add.
          AND EXISTS (SELECT 1 FROM jobs vj WHERE vj.id = r.job_id AND ${boardVisibleTo('vj', userId)})
      ON CONFLICT (profile_id, job_id) DO UPDATE SET
        score = EXCLUDED.score, components = EXCLUDED.components,
        explanation = EXCLUDED.explanation, weights_version = EXCLUDED.weights_version,
        -- A user's skip (T-311) survives rescoring; only the score and lane are refreshed.
        status = CASE WHEN matches.status = 'skipped' THEN 'skipped' ELSE EXCLUDED.status END,
        lane = EXCLUDED.lane, lane_reasons = EXCLUDED.lane_reasons,
        policy_version = EXCLUDED.policy_version,
        skip_reason = CASE WHEN matches.status = 'skipped' THEN matches.skip_reason END,
        updated_at = now()
      WHERE matches.user_id = ${userId}`);
  }
  let filteredExisting = 0;
  for (const chunk of chunks(filtered)) {
    const res = await tx.execute(sql`
      UPDATE matches m SET status = 'filtered', score = NULL, skip_reason = f.reason,
                           weights_version = f.weights_version, updated_at = now()
        FROM jsonb_to_recordset(${JSON.stringify(
          chunk.map((f) => ({
            job_id: f.jobId,
            reason: f.reason,
            weights_version: f.weightsVersion,
          })),
        )}::jsonb) AS f(job_id uuid, reason text, weights_version text)
       WHERE m.profile_id = ${profileId} AND m.job_id = f.job_id AND m.user_id = ${userId}
         AND m.status <> 'skipped'`);
    filteredExisting += res.rowCount ?? 0;
  }
  return { upserted: rows.length, filteredExisting, removedClosed };
}

export interface MatchRow {
  readonly jobId: string;
  readonly score: number | null;
  readonly status: string;
}

/** The profile's matches, best first (RLS-scoped). */
export async function listMatches(
  tx: Tx,
  userId: string,
  profileId: string,
  limit = 100,
): Promise<MatchRow[]> {
  const res = await tx.execute<{ job_id: string; score: number | null; status: string }>(sql`
    SELECT job_id, score, status FROM matches
    WHERE user_id = ${userId} AND profile_id = ${profileId}
    ORDER BY score DESC NULLS LAST, job_id LIMIT ${limit}`);
  return res.rows.map((r) => ({ jobId: r.job_id, score: r.score, status: r.status }));
}

/**
 * Asks the match worker to rescore one profile. `bucket` coalesces bursts (e.g. the hour of a
 * preferences edit, or the discovery run id): one workflow per profile per bucket. False when
 * that bucket already has its row.
 */
export async function enqueueMatchRefresh(
  tx: Tx,
  userId: string,
  profileId: string,
  bucket: string,
  trace: TraceOrigin,
): Promise<boolean> {
  return enqueueOutbox(tx, {
    userId,
    topic: 'workflow.match_profile',
    payload: { userId, profileId },
    trace,
    idempotencyKey: `match_profile:${profileId}:${bucket}`,
  });
}

/**
 * Marks profiles as needing a fresh match run (T-705 D1). Edits call this in their own user
 * transaction instead of enqueueing: the fan-out job turns "requested" into at most one run per
 * profile per hour. `'all'` stamps every active profile of the user (user-wide inputs such as the
 * experience bank). Returns how many profiles were stamped.
 */
export async function requestMatchRefresh(
  tx: Tx,
  userId: string,
  profileIds: readonly string[] | 'all',
): Promise<number> {
  if (profileIds !== 'all' && profileIds.length === 0) return 0;
  const which =
    profileIds === 'all'
      ? sql``
      : sql`AND id IN (${sql.join(
          profileIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`;
  const res = await tx.execute(sql`
    UPDATE profiles SET match_requested_at = now()
    WHERE user_id = ${userId} AND archived_at IS NULL ${which}`);
  return res.rowCount ?? 0;
}

/**
 * Onboarding's immediate first run (T-705 D2): one outbox row per active profile, bucket
 * `onboarding` (so once per profile ever), and `match_enqueued_at` stamped so the fan-out adds no
 * second run that hour. Returns how many profiles were enqueued.
 */
export async function enqueueOnboardingMatches(
  tx: Tx,
  userId: string,
  trace: TraceOrigin,
): Promise<number> {
  const profiles = await tx.execute<{ id: string }>(sql`
    SELECT id FROM profiles WHERE user_id = ${userId} AND archived_at IS NULL ORDER BY id`);
  const enqueued: string[] = [];
  for (const p of profiles.rows)
    if (await enqueueMatchRefresh(tx, userId, p.id, 'onboarding', trace)) enqueued.push(p.id);
  if (enqueued.length > 0)
    await tx.execute(sql`
      UPDATE profiles SET match_enqueued_at = now()
      WHERE user_id = ${userId} AND id IN (${sql.join(
        enqueued.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`);
  return enqueued.length;
}

/** The database's transaction start time, in ms: a match run's start for `markMatched`. */
export async function matchRunStartMs(tx: Tx): Promise<number> {
  const res = await tx.execute<{ ms: string }>(
    sql`SELECT (extract(epoch FROM now()) * 1000)::bigint::text AS ms`,
  );
  return Number(res.rows[0]?.ms);
}

/**
 * Records a finished run (T-705 D8): `last_matched_at` is the run's start, so a job enriched while
 * the run was going still counts as new for the next fan-out. Never moves backwards.
 */
export async function markMatched(
  tx: Tx,
  userId: string,
  profileId: string,
  startedAtMs: number,
): Promise<void> {
  await tx.execute(sql`
    UPDATE profiles
    SET last_matched_at = greatest(coalesce(last_matched_at, '-infinity'),
                                   to_timestamp(${startedAtMs}::double precision / 1000))
    WHERE id = ${profileId} AND user_id = ${userId}`);
}
