/**
 * Outcome analytics pipeline (T-507). `refreshOutcomeFacts` rebuilds one `outcome_facts` row per
 * submitted application for a user from the application, its match, job, artifacts and events;
 * `loadOutcomeFacts` reads them back for the rules; `saveRecommendations` stores the current
 * advice. The caller opens `withUserTx` (or `withSystemTx` with a user-subject scope): RLS limits
 * every statement to that user, and each query also filters on `user_id`. Only S1 columns and
 * global S0 job attributes are read; no answers, resumes or email are touched.
 */
import {
  buildValidatedNarrative,
  fitBandOf,
  responseOfState,
  type FitBand,
  type Lane,
  type OutcomeFact,
  type Recommendation,
  type Response,
  type StatsPayload,
} from '@autopilot/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { outcomeFacts, recommendations } from './schema/insights.js';
import type { Tx } from './tx.js';

const SUBMITTED_STATES = [
  'submitted',
  'acknowledged',
  'assessment',
  'interview_requested',
  'interviewing',
  'offer',
  'rejected',
  'ghosted',
] as const;

/** Order of progress through the hiring pipeline; `rejected` and `ghosted` are not stages. */
const STAGES = [
  'submitted',
  'acknowledged',
  'assessment',
  'interview_requested',
  'interviewing',
  'offer',
];
const RESPONDED = [
  'acknowledged',
  'assessment',
  'interview_requested',
  'interviewing',
  'offer',
  'rejected',
];

type Row = {
  id: string;
  profile_id: string | null;
  lane: string | null;
  state: string;
  submitted_at: Date | string | null;
  score: number | null;
  source: string | null;
  posted_at: Date | string | null;
  family_id: string | null;
  cover: boolean;
  form_schema: unknown;
  first_response_at: Date | string | null;
};

const LANE: readonly string[] = ['auto', 'one_tap', 'manual'];
const HOUR = 3_600_000;
/** Raw SQL returns timestamps as strings or dates depending on the driver path. */
const when = (v: Date | string | null): Date | null => (v === null ? null : new Date(v));

/** Every submitted application of the user with what the outcome facts need from its match and job. */
async function loadSubmitted(tx: Tx, userId: string): Promise<Row[]> {
  const states = sql.join(
    SUBMITTED_STATES.map((s) => sql`${s}`),
    sql`, `,
  );
  const responded = sql.join(
    RESPONDED.map((s) => sql`${s}`),
    sql`, `,
  );
  return (
    await tx.execute<Row>(sql`
      SELECT a.id, a.profile_id, a.lane, a.state,
             coalesce(a.submitted_at, (SELECT min(e.created_at) FROM application_events e
                WHERE e.application_id = a.id AND e.to_state = 'submitted')) AS submitted_at,
             m.score, js.key AS source, coalesce(j.posted_at, j.first_seen_at) AS posted_at,
             tc.family_id, fs.schema AS form_schema,
             EXISTS (SELECT 1 FROM artifacts r WHERE r.application_id = a.id AND r.kind = 'cover_letter') AS cover,
             (SELECT min(e.created_at) FROM application_events e
                WHERE e.application_id = a.id AND e.to_state IN (${responded})) AS first_response_at
      FROM applications a
      LEFT JOIN matches m ON m.id = a.match_id
      LEFT JOIN jobs j ON j.id = a.job_id
      LEFT JOIN job_sources js ON js.id = j.source_id
      LEFT JOIN title_catalog tc ON tc.id = j.title_id
      LEFT JOIN form_schemas fs ON fs.id = j.form_schema_id
      WHERE a.user_id = ${userId} AND a.state IN (${states})`)
  ).rows;
}

/** The furthest stage each application ever reached, from its events. */
async function furthestStages(
  tx: Tx,
  userId: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const reached = new Map<string, string>();
  if (ids.length > 0) {
    const idList = sql.join(
      ids.map((i) => sql`${i}::uuid`),
      sql`, `,
    );
    const seen = (
      await tx.execute<{ application_id: string; to_state: string }>(sql`
        SELECT DISTINCT application_id, to_state FROM application_events
        WHERE user_id = ${userId} AND application_id IN (${idList})`)
    ).rows;
    for (const s of seen) {
      const rank = STAGES.indexOf(s.to_state);
      const cur = reached.get(s.application_id);
      if (rank >= 0 && (cur === undefined || rank > STAGES.indexOf(cur))) {
        reached.set(s.application_id, s.to_state);
      }
    }
  }
  return reached;
}

/**
 * T-982: a form with no place for a cover letter says nothing about whether a letter helps, so its
 * fact has `coverLetter: null` and the cover letter rule never counts it. The db package cannot read
 * a form schema (the rule lives in ats-core), so the caller passes it in.
 */
export interface OutcomeFactOptions {
  readonly formHasNoCoverPlace?: (schema: unknown) => boolean;
}

export async function refreshOutcomeFacts(
  tx: Tx,
  userId: string,
  opts: OutcomeFactOptions = {},
): Promise<number> {
  const rows = await loadSubmitted(tx, userId);
  const reached = await furthestStages(
    tx,
    userId,
    rows.map((r) => r.id),
  );
  await tx.delete(outcomeFacts).where(eq(outcomeFacts.userId, userId));
  const values = rows.flatMap((r) => {
    const response = responseOfState(r.state);
    if (response === null) return [];
    const at = when(r.submitted_at);
    const posted = when(r.posted_at);
    const firstResponse = when(r.first_response_at);
    const ageMs = at !== null && posted !== null ? at.getTime() - posted.getTime() : null;
    return [
      {
        userId,
        applicationId: r.id,
        profileId: r.profile_id,
        lane: r.lane !== null && LANE.includes(r.lane) ? r.lane : null,
        titleFamilyId: r.family_id,
        fitBand: fitBandOf(r.score),
        source: r.source,
        postingAgeDays: ageMs === null ? null : Math.max(0, Math.floor(ageMs / (24 * HOUR))),
        resumeVariantId: null,
        coverLetter:
          !r.cover && r.form_schema != null && opts.formHasNoCoverPlace?.(r.form_schema) === true
            ? null
            : r.cover,
        response,
        timeToResponseH:
          at !== null && firstResponse !== null
            ? Math.max(0, Math.round((firstResponse.getTime() - at.getTime()) / HOUR))
            : null,
        stageReached: reached.get(r.id) ?? null,
      },
    ];
  });
  if (values.length > 0) await tx.insert(outcomeFacts).values(values);
  return values.length;
}

export async function loadOutcomeFacts(tx: Tx, userId: string): Promise<OutcomeFact[]> {
  const rows = await tx.select().from(outcomeFacts).where(eq(outcomeFacts.userId, userId));
  return rows.map((r) => ({
    applicationId: r.applicationId ?? r.id,
    lane: r.lane !== null && LANE.includes(r.lane) ? (r.lane as Lane) : null,
    fitBand: (r.fitBand ?? 'unknown') as FitBand,
    source: r.source,
    postingAgeDays: r.postingAgeDays,
    coverLetter: r.coverLetter,
    resumeVariantId: r.resumeVariantId,
    response: (r.response ?? 'pending') as Response,
    timeToResponseH: r.timeToResponseH,
  }));
}

/**
 * Stores the current advice. A rule already shown (status `new` or `applied`/`dismissed`) keeps its
 * row's status; its numbers and narrative refresh while it is still `new`. Rules that no longer
 * hold are withdrawn while still `new`.
 */
export async function saveRecommendations(
  tx: Tx,
  userId: string,
  recs: readonly Recommendation[],
  stats: StatsPayload,
  narrative: string,
): Promise<void> {
  const existing = await tx
    .select({
      id: recommendations.id,
      ruleKey: recommendations.ruleKey,
      status: recommendations.status,
    })
    .from(recommendations)
    .where(eq(recommendations.userId, userId));
  const keys = new Set(recs.map((r) => r.ruleKey));
  const stale = existing.filter((e) => e.status === 'new' && !keys.has(e.ruleKey as never));
  if (stale.length > 0) {
    await tx.delete(recommendations).where(
      and(
        eq(recommendations.userId, userId),
        inArray(
          recommendations.id,
          stale.map((s) => s.id),
        ),
      ),
    );
  }
  for (const r of recs) {
    const row = existing.find((e) => e.ruleKey === r.ruleKey && e.status === 'new');
    const values = {
      payload: r.action,
      statsPayload: {
        overall: stats.overall,
        totals: stats.totals,
        better: r.better,
        worse: r.worse,
        confidence: r.confidence,
      },
      narrative,
    };
    if (row !== undefined) {
      await tx.update(recommendations).set(values).where(eq(recommendations.id, row.id));
    } else if (!existing.some((e) => e.ruleKey === r.ruleKey)) {
      await tx
        .insert(recommendations)
        .values({ userId, ruleKey: r.ruleKey, status: 'new', ...values });
    }
  }
}

/** Rebuilds the facts, recomputes the stats and rules, and stores the advice. */
export async function refreshInsights(
  tx: Tx,
  userId: string,
  opts: OutcomeFactOptions = {},
): Promise<{ facts: number; stats: StatsPayload; narrative: string }> {
  const facts = await refreshOutcomeFacts(tx, userId, opts);
  const loaded = await loadOutcomeFacts(tx, userId);
  const { stats, narrative } = buildValidatedNarrative(loaded);
  await saveRecommendations(tx, userId, [...stats.recommendations], stats, narrative);
  return { facts, stats, narrative };
}

export interface RecommendationRow {
  readonly id: string;
  readonly ruleKey: string;
  readonly status: string;
  readonly payload: unknown;
  readonly statsPayload: unknown;
  readonly narrative: string | null;
  readonly createdAt: Date;
}

/** The user's stored advice, newest first. RLS and the `user_id` filter both limit it to them. */
export async function listRecommendations(tx: Tx, userId: string): Promise<RecommendationRow[]> {
  const rows = await tx
    .select({
      id: recommendations.id,
      ruleKey: recommendations.ruleKey,
      status: recommendations.status,
      payload: recommendations.payload,
      statsPayload: recommendations.statsPayload,
      narrative: recommendations.narrative,
      createdAt: recommendations.createdAt,
    })
    .from(recommendations)
    .where(eq(recommendations.userId, userId))
    .orderBy(sql`${recommendations.createdAt} DESC`);
  return rows;
}

/**
 * Accept (`applied`) or dismiss a recommendation that is still `new`. Returns false when the row is
 * not the user's or was already decided: a decision is never overwritten.
 */
export async function decideRecommendation(
  tx: Tx,
  userId: string,
  id: string,
  status: 'applied' | 'dismissed',
): Promise<boolean> {
  const rows = await tx
    .update(recommendations)
    .set({ status })
    .where(
      and(
        eq(recommendations.id, id),
        eq(recommendations.userId, userId),
        eq(recommendations.status, 'new'),
      ),
    )
    .returning({ id: recommendations.id });
  return rows.length > 0;
}
