/**
 * Loads what fit scoring needs and stores its results (T-309 part 2, docs/design/T-309.md).
 *
 * User data (profile, preferences, eligibility answers, experience bank, matches) is read and
 * written in the caller's user-scoped transaction, so RLS applies; every query also filters on
 * `user_id`. Job data is global S0. Nothing here calls a model.
 */
import type {
  Eligibility,
  FitResult,
  JobFacts,
  JobPlace,
  JobRequirement,
  KnockoutKind,
  PreferredLocation,
  SeekerFacts,
  SeniorityKey,
  WorkMode,
} from '@autopilot/core';
import type { TraceOrigin } from '@autopilot/contracts';
import { SENIORITY_KEYS, type LaneDecision } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { InvalidReferenceError } from './experience.js';
import { enqueueOutbox } from './outbox.js';
import { chunks } from './batch.js';
import { notAutoFlagged } from './posting-auto-flag.js';
import type { Tx } from './tx.js';

/** `matches.policy_version` until the lane policy (T-310) assigns a lane. */
export const UNASSIGNED_POLICY = 'unassigned';

const SENIORITY = new Set<string>(SENIORITY_KEYS);
const asSeniority = (k: string | null): SeniorityKey | null =>
  k !== null && SENIORITY.has(k) ? (k as SeniorityKey) : null;
const WORK_MODES = new Set<string>(['remote', 'hybrid', 'onsite']);

export interface SeekerLoad {
  readonly facts: SeekerFacts;
  /** Catalog titles of the profile, for title recall and the profile's query text. */
  readonly titleIds: readonly string[];
  readonly titleNames: readonly string[];
}

const yesNo = (v: string | undefined): boolean | null =>
  v === undefined
    ? null
    : /^y(es)?$/iu.test(v.trim())
      ? true
      : /^no?$/iu.test(v.trim())
        ? false
        : null;

/**
 * Eligibility from the user's own answers to risky intents (source `user` only: a pack default
 * or composed answer never decides a knockout). The profile's sponsorship preference wins when set.
 */
export function eligibilityFrom(
  answers: ReadonlyMap<string, string>,
  profileSponsorship: boolean | null,
): Eligibility {
  const noSponsorship = yesNo(answers.get('work_auth_no_sponsorship'));
  const sponsorship =
    profileSponsorship ??
    yesNo(answers.get('sponsorship_required')) ??
    (noSponsorship === null ? null : !noSponsorship);
  const clearanceRaw = answers.get('security_clearance')?.trim() ?? null;
  const clearance =
    clearanceRaw === null || clearanceRaw === ''
      ? null
      : /^(none|no|n\/?a|not applicable)$/iu.test(clearanceRaw)
        ? 'none'
        : clearanceRaw;
  return {
    sponsorshipRequired: sponsorship,
    usPerson: yesNo(answers.get('export_control')),
    clearance,
  };
}

/** Total years covered by the user's roles, overlaps merged; null without dated roles. */
export function yearsFromRoles(
  roles: readonly { start: string | null; end: string | null; isCurrent: boolean }[],
  now: Date,
): number | null {
  const spans = roles
    .filter((r) => r.start !== null)
    .map((r) => {
      const s = Date.parse(r.start ?? '');
      const e = r.isCurrent || r.end === null ? now.getTime() : Date.parse(r.end);
      return [s, Math.max(s, e)] as const;
    })
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e))
    .sort((a, b) => a[0] - b[0]);
  if (spans.length === 0) return null;
  let total = 0;
  let [cs, ce] = spans[0] ?? [0, 0];
  for (const [s, e] of spans.slice(1)) {
    if (s <= ce) ce = Math.max(ce, e);
    else {
      total += ce - cs;
      [cs, ce] = [s, e];
    }
  }
  total += ce - cs;
  return Math.round((total / (365.25 * 86_400_000)) * 10) / 10;
}

/** The profile's scoring inputs, or null when the profile is not the caller's or is archived. */
export async function loadSeekerFacts(
  tx: Tx,
  userId: string,
  profileId: string,
  now: Date,
): Promise<SeekerLoad | null> {
  const prof = await tx.execute<{ id: string }>(sql`
    SELECT id FROM profiles WHERE id = ${profileId} AND user_id = ${userId} AND archived_at IS NULL`);
  if (prof.rows.length === 0) return null;

  const titles = await tx.execute<{ title_id: string; title: string; level: string | null }>(sql`
    SELECT pt.title_id, tc.title, sl.key AS level
    FROM profile_titles pt
    JOIN title_catalog tc ON tc.id = pt.title_id
    LEFT JOIN seniority_levels sl ON sl.id = pt.seniority_level_id
    WHERE pt.profile_id = ${profileId} AND pt.user_id = ${userId}
    ORDER BY pt.priority NULLS LAST, tc.title`);

  const prefs = await tx.execute<{
    comp_floor: number | null;
    comp_target: number | null;
    comp_currency: string | null;
    locations: PreferredLocation[] | null;
    work_modes: string[] | null;
    relocation_ok: boolean | null;
    excluded_company_ids: string[] | null;
    visa_sponsorship_needed: boolean | null;
  }>(sql`
    SELECT comp_floor, comp_target, comp_currency, locations, work_modes, relocation_ok,
           excluded_company_ids, visa_sponsorship_needed
    FROM profile_preferences WHERE profile_id = ${profileId} AND user_id = ${userId}`);
  const p = prefs.rows[0];

  const answerRows = await tx.execute<{ key: string; value: string }>(sql`
    SELECT DISTINCT ON (qi.key) qi.key, a.value
    FROM answers a JOIN question_intents qi ON qi.id = a.intent_id
    WHERE a.user_id = ${userId} AND a.source = 'user' AND a.value IS NOT NULL
      AND qi.key IN ('sponsorship_required', 'work_auth_no_sponsorship', 'export_control', 'security_clearance')
    ORDER BY qi.key, a.updated_at DESC`);
  const answers = new Map(answerRows.rows.map((r) => [r.key, r.value]));

  const skillRows = await tx.execute<{ name: string }>(sql`
    SELECT name FROM skills WHERE user_id = ${userId}
    UNION
    SELECT DISTINCT unnest(tools) FROM experience_facts
      WHERE user_id = ${userId} AND never_use = false AND tools IS NOT NULL`);

  const roles = await tx.execute<{
    start_date: string | null;
    end_date: string | null;
    is_current: boolean;
  }>(sql`
    SELECT start_date::text, end_date::text, is_current FROM experience_items
    WHERE user_id = ${userId} AND kind = 'role'`);

  const facts: SeekerFacts = {
    profileId,
    titles: titles.rows.map((t) => ({ titleId: t.title_id, seniority: asSeniority(t.level) })),
    compFloor: p?.comp_floor ?? null,
    compTarget: p?.comp_target ?? null,
    compCurrency: p?.comp_currency ?? 'USD',
    locations: p?.locations ?? [],
    workModes: (p?.work_modes ?? []).filter((m): m is WorkMode => WORK_MODES.has(m)),
    relocationOk: p?.relocation_ok ?? null,
    excludedCompanyIds: p?.excluded_company_ids ?? [],
    eligibility: eligibilityFrom(answers, p?.visa_sponsorship_needed ?? null),
    skills: [...new Set(skillRows.rows.map((s) => s.name.trim()).filter((s) => s !== ''))].sort(),
    yearsExperience: yearsFromRoles(
      roles.rows.map((r) => ({ start: r.start_date, end: r.end_date, isCurrent: r.is_current })),
      now,
    ),
  };
  return {
    facts,
    titleIds: titles.rows.map((t) => t.title_id),
    titleNames: titles.rows.map((t) => t.title),
  };
}

/**
 * Open, fully enriched jobs mapped to one of `titleIds`, newest first. Each title reads its own top
 * `limit` straight off `jobs_title_recall_full_idx` (already in order), and the per-title heads are
 * merged: the work is titles x limit rows, not every job of every title (T-715).
 */
export async function titleCandidates(
  tx: Tx,
  titleIds: readonly string[],
  limit: number,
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
        AND ${notAutoFlagged('j2')}
      ORDER BY last_seen_at DESC NULLS LAST, id
      LIMIT ${limit}
    ) j
    ORDER BY j.last_seen_at DESC NULLS LAST, j.id
    LIMIT ${limit}`);
  return res.rows.map((r) => r.id);
}

const toDate = (v: string | Date | null): Date | null =>
  v === null ? null : v instanceof Date ? v : new Date(v);

/** Scoring inputs for the given jobs (S0). Unknown ids are skipped. */
export async function loadJobFacts(tx: Tx, jobIds: readonly string[]): Promise<JobFacts[]> {
  if (jobIds.length === 0) return [];
  const ids = sql.join(
    jobIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const jobs = await tx.execute<{
    id: string;
    company_id: string | null;
    title_id: string | null;
    seniority: string | null;
    remote_type: string | null;
    comp_min: number | null;
    comp_max: number | null;
    comp_currency: string | null;
    posted_at: string | Date | null;
    first_seen_at: string | Date | null;
    closed_at: string | Date | null;
    ghost_score: number | null;
  }>(sql`
    SELECT id, company_id, title_id, seniority, remote_type, comp_min, comp_max, comp_currency,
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
    SELECT job_id, kind, text, required, years FROM job_requirements WHERE job_id IN (${ids})`);
  const kos = await tx.execute<{ job_id: string; kind: KnockoutKind; detail: string | null }>(sql`
    SELECT job_id, kind, detail FROM job_knockouts WHERE job_id IN (${ids})`);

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

/**
 * Upserts scored matches for one profile, each with its lane decision (T-310): lane, the reason
 * codes and the policy version are written on every insert and update (AC 3). A job that now fails a hard filter keeps its row (history) but is marked `filtered` with
 * the reason and no score, so it drops out of the queue.
 */
export async function saveMatches(
  tx: Tx,
  userId: string,
  profileId: string,
  scored: readonly { jobId: string; result: ScoredResult; lane: LaneDecision }[],
  filtered: readonly { jobId: string; reason: string; weightsVersion: string }[],
): Promise<{ upserted: number; filteredExisting: number; removedClosed: number }> {
  // The FK ignores RLS: the profile must be the caller's own, checked in this transaction.
  // T-705 section 6, in the same statement (T-714 §5 allows two for 500 matches): a closed job
  // leaves the profile's matches on the next run (a skipped one too). The queue already hides it;
  // closed jobs are never recalled, so never re-added. A match an application points to is kept:
  // applications.match_id has no cascade, and the history stays. The delete is scoped to this
  // user and profile, so it touches nothing when the ownership check fails.
  const own = await tx.execute<{ own: boolean; removed: number }>(sql`
    WITH removed AS (
      DELETE FROM matches m USING jobs j
       WHERE m.profile_id = ${profileId} AND m.user_id = ${userId}
         AND j.id = m.job_id AND j.closed_at IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.match_id = m.id)
      RETURNING 1)
    SELECT EXISTS (SELECT 1 FROM profiles WHERE id = ${profileId} AND user_id = ${userId}) AS own,
           (SELECT count(*)::int FROM removed) AS removed`);
  if (own.rows[0]?.own !== true) throw new InvalidReferenceError('profile');
  const removedClosed = own.rows[0].removed;
  // T-714 §5: one multi-row upsert per 500 matches and one update for the filtered set.
  const byJob = new Map<string, (typeof scored)[number]>();
  for (const s of scored) {
    byJob.delete(s.jobId);
    byJob.set(s.jobId, s);
  }
  const rows = [...byJob.values()].map(({ jobId, result: r, lane }) => ({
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
