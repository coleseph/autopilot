/**
 * COGS report (T-508 section 9, feeds the D-20 pricing decision). Runs as `autopilot_analytics`,
 * which has column grants only, in a read-only transaction. Every row is an aggregate over at
 * least `MIN_GROUP` distinct users; no user id, trace id or application id leaves this module.
 */
import { sql } from 'drizzle-orm';
import { createDatabase, createPool, type PoolOptions } from './client.js';
import type { Tx } from './tx.js';

/** Smallest group a row may describe (distinct users). Smaller groups are dropped, not merged. */
export const MIN_GROUP = 10;
/**
 * Amazon Transcribe standard batch list price, us-east-1, first tier (USD per minute). A constant
 * on purpose: the report is an estimate; check the AWS price page before a pricing decision.
 */
export const TRANSCRIBE_USD_PER_MINUTE = 0.024;

export interface CogsWindow {
  readonly from: Date;
  readonly to: Date;
}

export interface ApplicationCostRow {
  readonly lane: string;
  readonly ats: string;
  readonly applications: number;
  readonly users: number;
  readonly p50Usd: number;
  readonly p90Usd: number;
  /** T-980 D7: checked against the estimated cost of a draft (DRAFT_COST_MICROS in the gateway). */
  readonly p95Usd: number;
  readonly meanUsd: number;
}

export interface UserMonthCostRow {
  readonly month: string;
  readonly users: number;
  readonly llmMeanUsd: number;
  readonly llmP90Usd: number;
  readonly embedMeanUsd: number;
  readonly voiceMeanUsd: number;
  readonly totalMeanUsd: number;
}

export interface CogsReport {
  readonly window: { from: string; to: string };
  readonly minGroup: number;
  readonly perApplication: ApplicationCostRow[];
  readonly perUserMonth: UserMonthCostRow[];
  /** Calls with no user (shared job enrichment), in USD: a fixed cost, not per user. */
  readonly sharedLlmUsd: number;
}

const usd = (micros: unknown) => Math.round(Number(micros ?? 0)) / 1_000_000;

/** One read-only transaction as the analytics role. */
export async function withAnalyticsTx<T>(
  options: PoolOptions,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const pool = createPool({ ...options, max: 1 });
  try {
    return await createDatabase(pool).transaction(async (tx) => {
      await tx.execute(sql`SET TRANSACTION READ ONLY`);
      await tx.execute(sql`SET LOCAL ROLE autopilot_analytics`);
      return fn(tx);
    });
  } finally {
    await pool.end();
  }
}

async function perApplication(tx: Tx, w: CogsWindow): Promise<ApplicationCostRow[]> {
  const res = await tx.execute<Record<string, string>>(sql`
    WITH submitted AS (
      SELECT DISTINCT e.application_id FROM application_events e
       WHERE e.to_state = 'submitted'
         AND e.created_at >= ${w.from.toISOString()}::timestamptz
         AND e.created_at <  ${w.to.toISOString()}::timestamptz
    ), traces AS (
      SELECT DISTINCT e.application_id, e.trace_id FROM application_events e
        JOIN submitted s ON s.application_id = e.application_id
       WHERE e.trace_id IS NOT NULL
    ), per_app AS (
      SELECT a.id, a.user_id, coalesce(a.lane, 'none') AS lane, coalesce(a.ats, 'none') AS ats,
             coalesce((SELECT sum(c.cost_usd_micros) FROM llm_calls c
                        WHERE c.transport IS DISTINCT FROM 'scripted'
                          AND c.trace_id IN (SELECT t.trace_id FROM traces t
                                              WHERE t.application_id = a.id)), 0) AS micros
        FROM applications a JOIN submitted s ON s.application_id = a.id
    )
    SELECT lane, ats, count(*)::text AS applications, count(DISTINCT user_id)::text AS users,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY micros)::text AS p50,
           percentile_cont(0.9) WITHIN GROUP (ORDER BY micros)::text AS p90,
           percentile_cont(0.95) WITHIN GROUP (ORDER BY micros)::text AS p95,
           avg(micros)::text AS mean
      FROM per_app GROUP BY lane, ats
    HAVING count(DISTINCT user_id) >= ${MIN_GROUP}
     ORDER BY lane, ats`);
  return res.rows.map((r) => ({
    lane: String(r['lane']),
    ats: String(r['ats']),
    applications: Number(r['applications']),
    users: Number(r['users']),
    p50Usd: usd(r['p50']),
    p90Usd: usd(r['p90']),
    p95Usd: usd(r['p95']),
    meanUsd: usd(r['mean']),
  }));
}

async function perUserMonth(tx: Tx, w: CogsWindow): Promise<UserMonthCostRow[]> {
  const voiceMicrosPerMs = (TRANSCRIBE_USD_PER_MINUTE * 1_000_000) / 60_000;
  const res = await tx.execute<Record<string, string>>(sql`
    WITH llm AS (
      SELECT user_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
             sum(cost_usd_micros) FILTER (WHERE route <> 'embed') AS llm,
             sum(cost_usd_micros) FILTER (WHERE route = 'embed') AS embed
        FROM llm_calls
       WHERE user_id IS NOT NULL
         AND transport IS DISTINCT FROM 'scripted'
         AND created_at >= ${w.from.toISOString()}::timestamptz
         AND created_at <  ${w.to.toISOString()}::timestamptz
       GROUP BY 1, 2
    ), voice AS (
      SELECT user_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
             sum(coalesce(duration_ms, 0)) * ${voiceMicrosPerMs}::float8 AS voice
        FROM practice_sessions
       WHERE created_at >= ${w.from.toISOString()}::timestamptz
         AND created_at <  ${w.to.toISOString()}::timestamptz
       GROUP BY 1, 2
    ), um AS (
      SELECT coalesce(l.user_id, v.user_id) AS user_id, coalesce(l.month, v.month) AS month,
             coalesce(l.llm, 0) AS llm, coalesce(l.embed, 0) AS embed, coalesce(v.voice, 0) AS voice
        FROM llm l FULL JOIN voice v ON v.user_id = l.user_id AND v.month = l.month
    )
    SELECT month, count(*)::text AS users,
           avg(llm)::text AS llm_mean,
           percentile_cont(0.9) WITHIN GROUP (ORDER BY llm)::text AS llm_p90,
           avg(embed)::text AS embed_mean, avg(voice)::text AS voice_mean,
           avg(llm + embed + voice)::text AS total_mean
      FROM um GROUP BY month
    HAVING count(*) >= ${MIN_GROUP}
     ORDER BY month`);
  return res.rows.map((r) => ({
    month: String(r['month']),
    users: Number(r['users']),
    llmMeanUsd: usd(r['llm_mean']),
    llmP90Usd: usd(r['llm_p90']),
    embedMeanUsd: usd(r['embed_mean']),
    voiceMeanUsd: usd(r['voice_mean']),
    totalMeanUsd: usd(r['total_mean']),
  }));
}

export async function loadCogsReport(tx: Tx, w: CogsWindow): Promise<CogsReport> {
  if (!(w.from < w.to)) throw new Error('from must be before to');
  const shared = await tx.execute<{ micros: string | null }>(sql`
    SELECT sum(cost_usd_micros)::text AS micros FROM llm_calls
     WHERE user_id IS NULL
       AND transport IS DISTINCT FROM 'scripted'
       AND created_at >= ${w.from.toISOString()}::timestamptz
       AND created_at <  ${w.to.toISOString()}::timestamptz`);
  return {
    window: { from: w.from.toISOString(), to: w.to.toISOString() },
    minGroup: MIN_GROUP,
    perApplication: await perApplication(tx, w),
    perUserMonth: await perUserMonth(tx, w),
    sharedLlmUsd: usd(shared.rows[0]?.micros),
  };
}
