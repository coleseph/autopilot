/**
 * The automatic scam flag on a posting (CO-16 part 2, TM-DSC-02). The scoring pass runs in the
 * workers under system scope `discovery`; a reviewer's clear runs under `posting_review`. Neither
 * can write posting_report_flags directly: both go through SECURITY DEFINER functions (migration
 * 0082), which check the scope, validate the arguments and return a token. Only closed signal codes
 * are stored, never posting text.
 */
import { sql, type SQL } from 'drizzle-orm';
import { paySql } from './pay.js';
import type { Tx } from './tx.js';

/** Mirrors the CHECK in migration 0082 and `SCAM_SIGNALS` in the scam score (packages/core/src/jobs/scam.ts). */
export const AUTO_FLAG_SIGNALS = [
  'payment_request',
  'off_platform_contact',
  'apply_host_mismatch',
  'pay_above_band',
  'free_mail_contact',
] as const;
export type AutoFlagSignal = (typeof AUTO_FLAG_SIGNALS)[number];

export type AutoFlagResult = 'flagged' | 'unchanged' | 'cleared' | 'retracted' | 'none';
const RESULTS: readonly string[] = ['flagged', 'unchanged', 'cleared', 'retracted', 'none'];

/**
 * Records the score of one posting's current content. A non-empty `signals` flags it (unless a
 * reviewer already cleared this same content); an empty one takes an earlier flag back.
 */
export async function applyAutoFlag(
  tx: Tx,
  jobId: string,
  contentHash: string,
  signals: readonly AutoFlagSignal[],
): Promise<AutoFlagResult> {
  const arr =
    signals.length === 0
      ? sql`ARRAY[]::text[]`
      : sql`ARRAY[${sql.join(
          signals.map((s) => sql`${s}`),
          sql`, `,
        )}]::text[]`;
  const res = await tx.execute<{ r: string }>(
    sql`SELECT app_posting_auto_flag(${jobId}::uuid, ${contentHash}, ${arr}) AS r`,
  );
  const r = res.rows[0]?.r;
  if (r === undefined || !RESULTS.includes(r)) throw new Error('unexpected auto flag result');
  return r as AutoFlagResult;
}

/** A reviewer decides a flagged posting is fine. True when a standing flag was cleared. */
export async function clearAutoFlag(tx: Tx, jobId: string): Promise<boolean> {
  const res = await tx.execute<{ r: boolean }>(
    sql`SELECT app_posting_auto_clear(${jobId}::uuid) AS r`,
  );
  return res.rows[0]?.r === true;
}

export interface ScamCandidate {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly applyUrl: string | null;
  readonly companyDomain: string | null;
  readonly boardAts: string | null;
  readonly seniority: string | null;
  readonly compMin: number | null;
  readonly compMax: number | null;
  readonly compPeriod: string | null;
  readonly compCurrency: string | null;
  readonly contentHash: string;
}

/** Open postings with text whose current content has not been scored, oldest first. */
export async function listScamCandidates(tx: Tx, limit: number): Promise<ScamCandidate[]> {
  const res = await tx.execute<{
    id: string;
    title: string;
    description_text: string;
    canonical_url: string | null;
    domain: string | null;
    ats: string | null;
    seniority: string | null;
    comp_min: number | null;
    comp_max: number | null;
    comp_period: string | null;
    comp_currency: string | null;
    content_hash: string;
  }>(sql`
    SELECT j.id, j.title, j.description_text, j.canonical_url, c.domain, b.ats, j.seniority,
           ${sql.raw(paySql('min', 'j'))} AS comp_min,
           ${sql.raw(paySql('max', 'j'))} AS comp_max, j.comp_period, j.comp_currency, j.content_hash
    FROM jobs j
    LEFT JOIN companies c ON c.id = j.company_id
    LEFT JOIN company_boards b ON b.id = j.board_id
    WHERE j.closed_at IS NULL AND j.content_hash IS NOT NULL
      AND j.scam_scored_hash IS DISTINCT FROM j.content_hash
      AND j.description_text IS NOT NULL
    ORDER BY j.first_seen_at NULLS LAST, j.id
    LIMIT ${limit}`);
  return res.rows.map((r) => ({
    id: r.id,
    title: r.title,
    description: r.description_text,
    applyUrl: r.canonical_url,
    companyDomain: r.domain,
    boardAts: r.ats,
    seniority: r.seniority,
    compMin: r.comp_min,
    compMax: r.comp_max,
    compPeriod: r.comp_period,
    compCurrency: r.comp_currency,
    contentHash: r.content_hash,
  }));
}

/** Remembers the content hash the score was computed for; a changed posting is picked up again. */
export async function markScamScored(tx: Tx, jobId: string, contentHash: string): Promise<void> {
  await tx.execute(
    sql`UPDATE jobs SET scam_scored_hash = ${contentHash} WHERE id = ${jobId} AND content_hash = ${contentHash}`,
  );
}

/**
 * SQL for "this job is not hidden by the automatic scam flag": true unless it is flagged and a
 * reviewer has not cleared it. `alias` is the jobs alias in the caller's query.
 */
export function notAutoFlagged(alias: string): SQL {
  if (!/^[a-z][a-z0-9_]{0,8}$/.test(alias)) throw new Error('invalid job alias');
  return sql`NOT EXISTS (SELECT 1 FROM posting_report_flags paf
    WHERE paf.job_id = ${sql.raw(alias)}.id AND paf.auto_flagged_at IS NOT NULL AND paf.auto_cleared_at IS NULL)`;
}

/**
 * True while the application's posting is hidden by the automatic scam flag (flagged and not
 * cleared by a reviewer). Call inside the user's own transaction: an application the caller does
 * not own is invisible under RLS and reads as false, so this never leaks another user's job.
 */
export async function applicationPostingFlagged(tx: Tx, applicationId: string): Promise<boolean> {
  const res = await tx.execute<{ flagged: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM applications a
        JOIN posting_report_flags paf ON paf.job_id = a.job_id
       WHERE a.id = ${applicationId}
         AND paf.auto_flagged_at IS NOT NULL AND paf.auto_cleared_at IS NULL) AS flagged`);
  return res.rows[0]?.flagged === true;
}
