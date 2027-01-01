/**
 * What the send approval check reads (T-955 D8 and sections 6 and 12). Everything comes from the caller's
 * transaction at send time, with no cache. It carries only what `coversSend` needs: for each form field,
 * its intent key and whether a saved, confirmed answer exists, never the answer (condition 6). A field of the stored
 * form with no live answer row, or a form that cannot be read, adds one unmapped field, which is never covered.
 * It logs nothing.
 *
 * `coveredToday` is counted here, so the caller must hold the approval row lock (lockSendApproval) when it
 * calls this: the count and the `submit_intent` write are then one atomic step (condition 2).
 */
import { sql } from 'drizzle-orm';
import { FORM_USABLE_J } from './crawl-detail.js';
import { loadEmployerVerdict } from './employer-facts.js';
import { inAppRecipient } from './in-app-delivery.js';
import type { Tx } from './tx.js';

export interface SendFactRow {
  /** The intent the field maps to; null when the mapper could not classify it. */
  readonly intent: string | null;
  /** Risky, or S2/S3: sent only from a saved, confirmed answer. */
  readonly risky: boolean;
  readonly confirmed: boolean;
}

export interface RawSendFacts {
  readonly profileId: string;
  readonly companyIds: readonly string[];
  readonly fit: number;
  readonly profileDailyCap: number | null;
  readonly profileFitThreshold: number | null;
  readonly coveredToday: number;
  readonly fields: readonly SendFactRow[];
  readonly provenancePassed: boolean;
  readonly scamFlag: boolean;
  readonly duplicate: boolean;
  /**
   * T-821 D8: the job's form is still being read by the crawl, or its last read ended without one
   * (the posting answered 404, or the read was given up). The stored form, if any, is from an older
   * listing and is not loaded, so the missing-form rule above refuses the send as well.
   */
  readonly formBeingRead: boolean;
  /** The person hides their profile from the job's company, or the original posting's (T-975, T-969 D11). */
  readonly companyBlocked: boolean;
  /** T-998: unanswered, clear, never or uncertain; unanswered is never read as no. */
  readonly employer: 'unanswered' | 'clear' | 'never' | 'uncertain';
  /**
   * Set for an in-app job (form host `autopilot`, T-969). Null days (not verified, or the job is no
   * longer the organisation's listed one) count as new: one-click sends only (condition 2).
   */
  readonly employerOrg: { readonly verifiedDaysAgo: number | null } | null;
}

interface Head extends Record<string, unknown> {
  profile_id: string | null;
  job_id: string | null;
  company_id: string | null;
  dup_company_id: string | null;
  company_name: string | null;
  dup_company_name: string | null;
  score: number | null;
  daily_cap: number | null;
  fit_threshold: number | null;
  scam: boolean;
  duplicate: boolean;
  provenance: boolean;
  native: boolean;
  blocked: boolean;
  form_reading: boolean;
}

/**
 * A field of the stored form with no live answer row is never checked by the answer rows, so a
 * certification with no row would slip through (review of #781). Any such field, or a form that is
 * missing, empty or unreadable, becomes one unmapped field that `coversSend` refuses.
 */
async function unmappedFields(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<readonly SendFactRow[]> {
  const form = await tx.execute<{ total: string; unanswered: string }>(sql`
    SELECT count(*) AS total,
           count(*) FILTER (WHERE s.sig IS NULL OR NOT EXISTS (
             SELECT 1 FROM application_answers aa
              WHERE aa.application_id = ${applicationId} AND aa.user_id = ${userId}
                AND aa.field_signature = s.sig AND aa.status <> 'superseded')) AS unanswered
      FROM (SELECT DISTINCT f.value ->> 'signature' AS sig
              FROM applications a
              JOIN jobs j ON j.id = a.job_id
              JOIN form_schemas fs ON fs.id = j.form_schema_id AND ${FORM_USABLE_J}
             CROSS JOIN LATERAL jsonb_array_elements(
                   CASE WHEN jsonb_typeof(fs.schema -> 'fields') = 'array'
                        THEN fs.schema -> 'fields' ELSE '[]'::jsonb END) AS f
             WHERE a.id = ${applicationId} AND a.user_id = ${userId}) s`);
  const total = Number(form.rows[0]?.total ?? 0);
  const unanswered = Number(form.rows[0]?.unanswered ?? 0);
  return total === 0 || unanswered > 0 ? [{ intent: null, risky: true, confirmed: false }] : [];
}

/** Sends already past their click today under any approval, counted under the approval row lock. */
async function coveredToday(tx: Tx, userId: string, utcDayStart: Date): Promise<number> {
  const today = await tx.execute<{ n: string }>(sql`
    SELECT count(*) AS n FROM application_events
     WHERE user_id = ${userId} AND event = 'start_submit' AND approval_id IS NOT NULL
       AND created_at >= ${utcDayStart.toISOString()}`);
  return Number(today.rows[0]?.n ?? 0);
}

/** One fact per stored answer row of the application: its intent, risk and whether it is confirmed. */
async function answerFacts(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<readonly SendFactRow[]> {
  const answers = await tx.execute<{
    intent: string | null;
    risky: boolean;
    confirmed: boolean;
  }>(sql`
    SELECT aa.intent_key AS intent,
           (qi.key IS NULL OR qi.risk_class = 'risky' OR qi.sensitivity IN ('S2', 'S3')) AS risky,
           (aa.decision = 'stored') AS confirmed
      FROM application_answers aa
      LEFT JOIN question_intents qi ON qi.key = aa.intent_key
     WHERE aa.application_id = ${applicationId} AND aa.user_id = ${userId}`);
  return answers.rows;
}

/** null when the application has no profile or job (nothing to cover). `utcDayStart` is the start of today in UTC. */
export async function loadSendFacts(
  tx: Tx,
  userId: string,
  applicationId: string,
  utcDayStart: Date,
): Promise<RawSendFacts | null> {
  const head = await tx.execute<Head>(sql`
    SELECT a.profile_id, a.job_id, j.company_id, dj.company_id AS dup_company_id, m.score,
           co.name AS company_name, dco.name AS dup_company_name,
           p.daily_cap, p.fit_threshold,
           EXISTS (SELECT 1 FROM posting_report_flags f
                    WHERE f.job_id IN (a.job_id, j.duplicate_of)
                      AND (f.flagged_at IS NOT NULL
                           OR (f.auto_flagged_at IS NOT NULL AND f.auto_cleared_at IS NULL))) AS scam,
           EXISTS (SELECT 1 FROM applications o
                    WHERE o.user_id = a.user_id AND o.id <> a.id
                      AND (o.job_id = a.job_id OR o.job_id = j.duplicate_of OR o.job_id IN
                           (SELECT d.id FROM jobs d WHERE d.duplicate_of = a.job_id))
                      AND (o.submitted_at IS NOT NULL OR o.state = 'submitting')) AS duplicate,
           EXISTS (SELECT 1 FROM application_drafts d
                    WHERE d.application_id = a.id AND d.cited_fact_ids IS NOT NULL
                      AND cardinality(d.cited_fact_ids) > 0
                      AND NOT EXISTS (
                        SELECT 1 FROM unnest(d.cited_fact_ids) AS cf(id)
                         LEFT JOIN experience_facts x ON x.id = cf.id AND x.user_id = a.user_id
                         WHERE x.id IS NULL OR x.never_use OR x.updated_at > d.updated_at)) AS provenance,
           EXISTS (SELECT 1 FROM candidate_visibility_blocks b WHERE b.user_id = a.user_id
                    AND b.company_id IN (j.company_id, dj.company_id)) AS blocked,
           coalesce(fs.schema ->> 'ats' = 'autopilot', false) AS native,
           NOT (${FORM_USABLE_J}) AS form_reading
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      LEFT JOIN form_schemas fs ON fs.id = j.form_schema_id LEFT JOIN jobs dj ON dj.id = j.duplicate_of
      LEFT JOIN companies co ON co.id = j.company_id LEFT JOIN companies dco ON dco.id = dj.company_id
      LEFT JOIN matches m ON m.id = a.match_id LEFT JOIN profiles p ON p.id = a.profile_id
     WHERE a.id = ${applicationId} AND a.user_id = ${userId}`);
  const h = head.rows[0];
  if (h === undefined || h.profile_id === null) return null;
  const answers = await answerFacts(tx, userId, applicationId);
  const companyIds = [h.company_id, h.dup_company_id].filter((x): x is string => x !== null);
  const companyNames = [h.company_name, h.dup_company_name].filter((x): x is string => x !== null);
  const unmapped = await unmappedFields(tx, userId, applicationId);
  return {
    profileId: h.profile_id,
    companyIds,
    fit: h.score ?? 0,
    profileDailyCap: h.daily_cap,
    profileFitThreshold: h.fit_threshold,
    coveredToday: await coveredToday(tx, userId, utcDayStart),
    fields: [...answers, ...unmapped],
    provenancePassed: h.provenance,
    scamFlag: h.scam,
    duplicate: h.duplicate,
    formBeingRead: h.form_reading,
    companyBlocked: h.blocked,
    employer: await loadEmployerVerdict(tx, userId, { companyIds, companyNames }),
    employerOrg: h.native
      ? { verifiedDaysAgo: (await inAppRecipient(tx, applicationId))?.verifiedDaysAgo ?? null }
      : null,
  };
}

/**
 * Applications of this user already past their click under this approval: `start_submit` carried it and the
 * application has not settled (D10). Counted under the approval row lock, so a withdrawal reports them.
 */
export async function countSendingUnder(
  tx: Tx,
  userId: string,
  approvalId: string,
): Promise<number> {
  const res = await tx.execute<{ n: string }>(sql`
    SELECT count(DISTINCT a.id) AS n
      FROM applications a
      JOIN application_events e ON e.application_id = a.id
     WHERE a.user_id = ${userId} AND a.state = 'submitting'
       AND e.event = 'start_submit' AND e.approval_id = ${approvalId}`);
  return Number(res.rows[0]?.n ?? 0);
}

// Read with the send facts at the click and at the draft step (T-956 part 4).
export * from './placement-facts.js';
export * from './employer-facts.js';
export * from './draft-placement.js';
export * from './drafted-recovery.js';
export * from './queue-reserve.js';
