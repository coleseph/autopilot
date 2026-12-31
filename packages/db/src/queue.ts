/**
 * Ranked-queue persistence (T-311). Reads run in the caller's user transaction (RLS); every query
 * still names the user. `reserveQueuedApplication` must be called after `lockUserCaps` in the same
 * transaction, so the count and the insert are serialized per user (AB-01, AC 1).
 */
import {
  COOLDOWN_COUNTED_STATES,
  COUNTED_ONLY_IF_SUBMITTED,
  companyKeyFrom,
  type CapUsage,
  type QueueCandidate,
} from '@autopilot/core';
import {
  LaneSchema,
  type Lane,
  type QueueSkipReason,
  type TraceOrigin,
} from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import { applyTransition } from './applications.js';
import {
  formStateOf,
  type DetailReason,
  type DetailState,
  type PostingFormState,
} from './crawl-detail.js';
import {
  notApplied,
  ageFrom,
  factColumns,
  factsFrom,
  QUEUE_WINDOW,
  type FactColumns,
  type PostingFacts,
} from './queue-shelf.js';
import { boardVisibleTo } from './board-visibility.js';
import { JOB_ATS_CB_J } from './job-ats.js';
import { notAutoFlagged } from './posting-auto-flag.js';
import type { Tx } from './tx.js';

const DAY_MS = 86_400_000;

export interface QueueCandidateRow extends QueueCandidate {
  readonly title: string;
  readonly company: string | null;
  readonly laneReasons: readonly string[];
  /** T-307: 0 to 1, null before the dedupe pass has scored the job. */
  readonly ghostScore: number | null;
  readonly ghostReasons: readonly string[];
  /** What the posting itself requires (T-306): shown so the user can check before applying. */
  readonly knockouts: readonly { readonly kind: string; readonly detail: string | null }[];
  /** T-821: whether the crawl has read the application form for the stored listing. */
  readonly formState: PostingFormState;
  readonly facts: PostingFacts;
  /** The stored fit components (T-309); read with core's `fitSummary`. */
  readonly components: unknown;
  readonly savedAt: Date | null;
}

const counted = sql.join(
  COOLDOWN_COUNTED_STATES.map((s) => sql`${s}`),
  sql`, `,
);
const onlyIfSubmitted = sql.join(
  COUNTED_ONLY_IF_SUBMITTED.map((s) => sql`${s}`),
  sql`, `,
);
/** An application that holds a cap slot, as of its anchor (submitted_at, else created_at). */
const reserving = sql`a.state IN (${counted})
  AND NOT (a.state IN (${onlyIfSubmitted}) AND a.submitted_at IS NULL)`;

/** Serializes every cap decision for one user (docs/design/T-202.md section 5). */
export async function lockUserCaps(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`cap:${userId}`}, 0))`);
}

export { QUEUE_WINDOW };

/** Keyset cursor: the last row of the previous window (fit descending, then job id). */
export interface QueueCursor {
  readonly fit: number;
  readonly jobId: string;
}

type CandidateDbRow = {
  match_id: string;
  job_id: string;
  title: string;
  company_id: string | null;
  company: string | null;
  score: number;
  posted: string | null;
  lane: string | null;
  lane_reasons: string[] | null;
  ghost_score: number | null;
  ghost_reasons: string[] | null;
  knockouts: { kind: string; detail: string | null }[] | null;
  cooling: boolean;
} & FactColumns &
  FormDbRow;

type FormDbRow = {
  has_form: boolean;
  dq_state: DetailState | null;
  dq_reason: DetailReason | null;
};

const FORM_COLUMNS = sql`(j.form_schema_id IS NOT NULL) AS has_form, dq.state AS dq_state, dq.reason AS dq_reason`;
const FORM_JOIN = sql`LEFT JOIN posting_detail_queue dq ON dq.job_id = j.id`;

function formStateFrom(r: FormDbRow): PostingFormState {
  return formStateOf(
    r.dq_state === null || r.dq_reason === null ? null : { state: r.dq_state, reason: r.dq_reason },
    r.has_form,
  );
}

function candidateFrom(r: CandidateDbRow, now: Date): QueueCandidateRow {
  return {
    matchId: r.match_id,
    jobId: r.job_id,
    title: r.title,
    company: r.company,
    companyKey: companyKeyFrom(r.company_id, r.company),
    fit: r.score,
    daysSincePosting: ageFrom(r.posted, now),
    lane: r.lane === null ? null : LaneSchema.parse(r.lane),
    laneReasons: r.lane_reasons ?? [],
    ghostScore: r.ghost_score,
    ghostReasons: r.ghost_reasons ?? [],
    knockouts: r.knockouts ?? [],
    companyCoolingDown: r.cooling,
    formState: formStateFrom(r),
    facts: factsFrom(r),
    components: r.components,
    savedAt: r.saved_at === null ? null : new Date(r.saved_at),
  };
}

/**
 * A profile's queue candidates: scored matches on open jobs with no application yet for that job
 * (any profile), with the company's cooldown state. One window of at most `max` rows, best fit
 * first, after `after` when given. The window is cut before the knockout aggregate runs, so the
 * lateral join touches `max` jobs, not every scored match.
 */
export async function loadQueueCandidates(
  tx: Tx,
  userId: string,
  profileId: string,
  now: Date,
  max = QUEUE_WINDOW,
  after?: QueueCursor,
): Promise<QueueCandidateRow[]> {
  const since = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const afterClause =
    after === undefined
      ? sql``
      : sql`AND (m.score < ${after.fit} OR (m.score = ${after.fit} AND m.job_id > ${after.jobId}::uuid))`;
  const res = await tx.execute<CandidateDbRow>(sql`
    WITH recent AS (
      SELECT DISTINCT coalesce(j.company_id::text, 'name:' || lower(coalesce(c.name, ''))) AS k
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      LEFT JOIN companies c ON c.id = j.company_id
      WHERE a.user_id = ${userId} AND ${reserving}
        AND coalesce(a.submitted_at, a.created_at) >= ${since}
    ),
    top AS (
      SELECT m.id AS match_id, m.job_id, m.score, m.lane, m.lane_reasons, m.components, m.saved_at
      FROM matches m
      JOIN jobs j ON j.id = m.job_id
      WHERE m.user_id = ${userId} AND m.profile_id = ${profileId} AND m.status = 'scored'
        AND m.score IS NOT NULL AND j.closed_at IS NULL AND j.duplicate_of IS NULL ${afterClause}
        AND ${notApplied(userId)}
        AND NOT EXISTS (SELECT 1 FROM posting_reports r
                        WHERE r.user_id = ${userId} AND r.job_id = m.job_id)
        AND ${notAutoFlagged('j')}
        AND ${boardVisibleTo('j', userId)}
      ORDER BY m.score DESC, m.job_id
      LIMIT ${max}
    )
    SELECT t.match_id, t.job_id, j.title, j.company_id, c.name AS company, t.score,
           coalesce(j.posted_at, j.first_seen_at)::text AS posted, t.lane, t.lane_reasons,
           j.ghost_score, j.ghost_reasons, kn.knockouts, ${factColumns}, t.components,
           t.saved_at::text AS saved_at,
           (j.company_id IS NOT NULL AND j.company_id::text IN (SELECT k FROM recent)) AS cooling,
           ${FORM_COLUMNS}
    FROM top t
    JOIN jobs j ON j.id = t.job_id
    ${FORM_JOIN}
    LEFT JOIN companies c ON c.id = j.company_id
    LEFT JOIN LATERAL (
      SELECT json_agg(json_build_object('kind', k.kind, 'detail', k.detail) ORDER BY k.kind, k.id) AS knockouts
      FROM job_knockouts k WHERE k.job_id = j.id
    ) kn ON true
    ORDER BY t.score DESC, t.job_id`);
  return res.rows.map((r) => candidateFrom(r, now));
}

/** Reservations in the rolling day and week: the user's (all profiles), the profile's, the board's. */
export async function loadReservationUsage(
  tx: Tx,
  userId: string,
  profileId: string,
  boardId: string | null,
  now: Date,
): Promise<CapUsage> {
  const day = new Date(now.getTime() - DAY_MS).toISOString();
  const week = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const res = await tx.execute<{
    u_day: number;
    u_week: number;
    p_day: number;
    p_week: number;
    b_day: number;
  }>(sql`
    SELECT
      count(*) FILTER (WHERE t >= ${day})::int AS u_day,
      count(*)::int AS u_week,
      count(*) FILTER (WHERE t >= ${day} AND profile_id = ${profileId})::int AS p_day,
      count(*) FILTER (WHERE profile_id = ${profileId})::int AS p_week,
      count(*) FILTER (WHERE t >= ${day} AND ${boardId}::uuid IS NOT NULL
                         AND board_id = ${boardId}::uuid)::int AS b_day
    FROM (
      SELECT a.profile_id, j.board_id, coalesce(a.submitted_at, a.created_at) AS t
      FROM applications a
      LEFT JOIN jobs j ON j.id = a.job_id
      WHERE a.user_id = ${userId} AND ${reserving}
    ) r
    WHERE t >= ${week}`);
  const r = res.rows[0];
  return {
    user: { day: r?.u_day ?? 0, week: r?.u_week ?? 0 },
    profile: { day: r?.p_day ?? 0, week: r?.p_week ?? 0 },
    boardDay: r?.b_day ?? 0,
  };
}

export interface QueueMatch {
  readonly matchId: string;
  readonly profileId: string;
  readonly jobId: string;
  readonly status: string;
  readonly fit: number | null;
  readonly lane: Lane | null;
  readonly companyId: string | null;
  readonly companyName: string | null;
  readonly boardId: string | null;
  readonly ats: string | null;
  readonly jobClosed: boolean;
  readonly profileArchived: boolean;
  readonly formState: PostingFormState;
}

export async function loadQueueMatch(
  tx: Tx,
  userId: string,
  matchId: string,
): Promise<QueueMatch | null> {
  const res = await tx.execute<
    {
      profile_id: string;
      job_id: string;
      status: string;
      score: number | null;
      lane: string | null;
      company_id: string | null;
      company: string | null;
      board_id: string | null;
      ats: string | null;
      closed: boolean;
      archived: boolean;
    } & FormDbRow
  >(sql`
    SELECT m.profile_id, m.job_id, m.status, m.score, m.lane, j.company_id, c.name AS company,
           j.board_id, ${JOB_ATS_CB_J} AS ats, j.closed_at IS NOT NULL AS closed, p.archived_at IS NOT NULL AS archived,
           ${FORM_COLUMNS}
    FROM matches m
    JOIN jobs j ON j.id = m.job_id
    ${FORM_JOIN}
    JOIN profiles p ON p.id = m.profile_id
    LEFT JOIN companies c ON c.id = j.company_id
    LEFT JOIN company_boards cb ON cb.id = j.board_id
    WHERE m.id = ${matchId} AND m.user_id = ${userId}
      AND ${boardVisibleTo('j', userId)}`);
  const r = res.rows[0];
  if (r === undefined) return null;
  return {
    matchId,
    profileId: r.profile_id,
    jobId: r.job_id,
    status: r.status,
    fit: r.score,
    lane: r.lane === null ? null : LaneSchema.parse(r.lane),
    companyId: r.company_id,
    companyName: r.company,
    boardId: r.board_id,
    ats: r.ats,
    jobClosed: r.closed,
    profileArchived: r.archived,
    formState: formStateFrom(r),
  };
}

export async function matchExists(tx: Tx, userId: string, matchId: string): Promise<boolean> {
  const res = await tx.execute(
    sql`SELECT 1 FROM matches WHERE id = ${matchId} AND user_id = ${userId}`,
  );
  return res.rows.length > 0;
}

/** The application already reserved for this match, if any (accept is idempotent). */
export async function applicationForMatch(
  tx: Tx,
  userId: string,
  matchId: string,
): Promise<{ id: string; lane: Lane | null } | null> {
  const res = await tx.execute<{ id: string; lane: string | null }>(sql`
    SELECT id, lane FROM applications
    WHERE user_id = ${userId} AND idempotency_key = ${`queue:${matchId}`}`);
  const r = res.rows[0];
  return r === undefined
    ? null
    : { id: r.id, lane: r.lane === null ? null : LaneSchema.parse(r.lane) };
}

/**
 * True when the user already has an application for this job from any profile (one per posting).
 * The accept route uses `hasApplicationForRole` (T-952), which also counts the job's other copies.
 */
export async function hasApplicationForJob(
  tx: Tx,
  userId: string,
  jobId: string,
): Promise<boolean> {
  const res = await tx.execute(sql`
    SELECT 1 FROM applications WHERE user_id = ${userId} AND job_id = ${jobId} LIMIT 1`);
  return res.rows.length > 0;
}

/**
 * Creates the application in `matched` and moves it to `queued` through the state machine, which
 * enqueues the draft workflow. Caller holds `lockUserCaps` and has checked caps and the cooldown.
 */
export async function reserveQueuedApplication(
  tx: Tx,
  input: {
    readonly userId: string;
    readonly match: QueueMatch;
    readonly lane: Lane;
    readonly trace: TraceOrigin;
    /** T-956: the automatic placer reserves under its own name; default is the person. */
    readonly actor?: 'worker:placer';
  },
): Promise<string> {
  const { userId, match } = input;
  const res = await tx.execute<{ id: string }>(sql`
    INSERT INTO applications (user_id, profile_id, job_id, match_id, state, lane, ats, idempotency_key)
    VALUES (${userId}, ${match.profileId}, ${match.jobId}, ${match.matchId}, 'matched', ${input.lane},
            ${match.ats ?? 'unknown'}, ${`queue:${match.matchId}`})
    RETURNING id`);
  const id = res.rows[0]?.id;
  if (id === undefined) throw new Error('applications insert returned no row');
  await applyTransition(tx, {
    applicationId: id,
    event: 'queue',
    actor: input.actor ?? `user:${userId}`,
    reason: input.actor === undefined ? 'user_action' : 'lane_policy',
    trace: input.trace,
  });
  return id;
}

/** Records a skip with a closed reason code (kept for tuning); the match leaves the queue. */
export async function skipMatch(
  tx: Tx,
  userId: string,
  matchId: string,
  reason: QueueSkipReason,
): Promise<boolean> {
  const res = await tx.execute(sql`
    UPDATE matches SET status = 'skipped', skip_reason = ${reason}, skipped_at = now(),
                       updated_at = now()
    WHERE id = ${matchId} AND user_id = ${userId} AND status = 'scored'
    RETURNING id`);
  return res.rows.length > 0;
}

/** At most this many postings move to the front of the detail queue per queue view (T-821 D5). */
export const DETAIL_REQUESTS_PER_VIEW = 20;

/**
 * T-821: asks the crawl to read these jobs' forms first. Runs in the user's transaction; the
 * definer function acts only on jobs this user has a match for. Returns how many rows moved.
 */
export async function requestPostingDetails(tx: Tx, jobIds: readonly string[]): Promise<number> {
  // In id order, as every writer of the queue locks its rows: two views never wait on each other.
  const ids = [...new Set(jobIds.slice(0, DETAIL_REQUESTS_PER_VIEW))].sort();
  if (ids.length === 0) return 0;
  const res = await tx.execute<{ moved: boolean }>(sql`
    SELECT app_request_posting_detail(x.id) AS moved
      FROM unnest(ARRAY[${sql.join(
        ids.map((i) => sql`${i}::uuid`),
        sql`, `,
      )}]) AS x(id)`);
  return res.rows.filter((r) => r.moved).length;
}
