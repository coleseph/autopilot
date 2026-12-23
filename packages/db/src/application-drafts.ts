/**
 * application_drafts repository (T-412). The tailored resume and cover letter exactly as the
 * review screen shows them, plus the employer's label for each form field. Written by the
 * application workflow after the provenance validator passed; read by the review route. Call
 * inside withUserTx (RLS) or, from a worker with no user session, withSystemTx.
 */
import { sql } from 'drizzle-orm';
import { ApplicationNotOwnedError } from './application-answers.js';
import { reviseIfApproved } from './approval.js';
import type { Tx } from './tx.js';

export interface DraftInput {
  readonly userId: string;
  readonly applicationId: string;
  /** TailoredResume as validated by the provenance validator. */
  readonly resume: unknown;
  /** Cover letter text and fact ids, or null while none is drafted. */
  readonly coverLetter?: unknown;
  /** Form field signature to the employer's label. */
  readonly fieldLabels?: Readonly<Record<string, string>>;
  readonly promptVersion?: string | null;
}

export interface DraftRow {
  readonly resume: unknown;
  readonly coverLetter: unknown;
  readonly fieldLabels: Readonly<Record<string, string>>;
  /** T-708: the version an approval names. */
  readonly version: number;
}

/**
 * One draft per application; a new run replaces the earlier one. The version always moves forward
 * (never back to 1), so an approval of an earlier draft can never match the new one (T-708), and
 * an approved application goes back to review.
 */
export async function saveApplicationDraft(tx: Tx, input: DraftInput): Promise<void> {
  const own = await tx.execute(
    sql`SELECT 1 FROM applications WHERE id = ${input.applicationId} AND user_id = ${input.userId}`,
  );
  if (own.rows.length === 0) throw new ApplicationNotOwnedError();
  await reviseIfApproved(tx, {
    applicationId: input.applicationId,
    actor: 'worker:draft',
    reason: 'draft_edited',
    trace: { traceId: null },
  });
  await tx.execute(sql`
    INSERT INTO application_drafts (user_id, application_id, resume, cover_letter, field_labels, prompt_version)
    VALUES (${input.userId}, ${input.applicationId}, ${JSON.stringify(input.resume)}::jsonb,
            ${input.coverLetter === undefined || input.coverLetter === null ? null : JSON.stringify(input.coverLetter)}::jsonb,
            ${JSON.stringify(input.fieldLabels ?? {})}::jsonb, ${input.promptVersion ?? null})
    ON CONFLICT (application_id) DO UPDATE
       SET resume = EXCLUDED.resume, cover_letter = EXCLUDED.cover_letter,
           field_labels = EXCLUDED.field_labels, prompt_version = EXCLUDED.prompt_version,
           version = application_drafts.version + 1, last_client_key = NULL`);
}

type DraftSql = {
  resume: unknown;
  cover_letter: unknown;
  field_labels: Record<string, string>;
  version: number;
};

export async function loadApplicationDraft(
  tx: Tx,
  applicationId: string,
): Promise<DraftRow | null> {
  const res = await tx.execute<DraftSql>(sql`
    SELECT resume, cover_letter, field_labels, version
      FROM application_drafts WHERE application_id = ${applicationId}`);
  const r = res.rows[0];
  return r === undefined
    ? null
    : {
        resume: r.resume,
        coverLetter: r.cover_letter,
        fieldLabels: r.field_labels,
        version: r.version,
      };
}

export interface ReviewAnswerRow {
  /** The application_answers row id (the copy sheet's field id, T-732). */
  readonly id: string;
  readonly fieldSignature: string;
  readonly intentKey: string | null;
  readonly decision: 'stored' | 'derive' | 'compose_text' | 'needs_you';
  readonly status: 'pending' | 'ready' | 'needs_you';
  readonly answerRef: string | null;
  readonly value: string | null;
  readonly factIds: readonly string[];
  /** Classified S3 by the intent catalog; an intent the catalog does not know is treated as S3. */
  readonly sensitive: boolean;
}

/** The live answer decisions for an application; superseded and skipped optional fields are left out. */
export async function listReviewAnswers(tx: Tx, applicationId: string): Promise<ReviewAnswerRow[]> {
  const res = await tx.execute<{
    id: string;
    field_signature: string;
    intent_key: string | null;
    decision: ReviewAnswerRow['decision'];
    status: ReviewAnswerRow['status'];
    answer_ref: string | null;
    value: string | null;
    fact_ids: string[] | null;
    sensitive: boolean;
  }>(sql`
    SELECT a.id, a.field_signature, a.intent_key, a.decision, a.status, a.answer_ref, a.value, a.fact_ids,
           CASE
             WHEN a.intent_key IS NULL THEN false
             WHEN NOT EXISTS (SELECT 1 FROM question_intents q WHERE q.key = a.intent_key) THEN true
             ELSE EXISTS (SELECT 1 FROM question_intents q WHERE q.key = a.intent_key AND q.sensitivity = 'S3')
           END AS sensitive
      FROM application_answers a
     WHERE a.application_id = ${applicationId}
       AND a.status <> 'superseded' AND a.decision <> 'skip_optional'
     ORDER BY a.created_at, a.id`);
  return res.rows.map((r) => ({
    id: r.id,
    fieldSignature: r.field_signature,
    intentKey: r.intent_key,
    decision: r.decision,
    status: r.status,
    answerRef: r.answer_ref,
    value: r.value,
    factIds: r.fact_ids ?? [],
    sensitive: r.sensitive,
  }));
}

export interface CopySheetTarget {
  readonly state: string;
  readonly title: string;
  readonly company: string;
  readonly url: string | null;
}

/** What the Manual-lane copy sheet shows about the posting (T-732), or null when not visible. */
export async function loadCopySheetTarget(
  tx: Tx,
  applicationId: string,
): Promise<CopySheetTarget | null> {
  const res = await tx.execute<{
    state: string;
    title: string | null;
    company: string | null;
    url: string | null;
  }>(sql`
    SELECT a.state, j.title, c.name AS company, j.canonical_url AS url
      FROM applications a
      LEFT JOIN jobs j ON j.id = a.job_id
      LEFT JOIN companies c ON c.id = j.company_id
     WHERE a.id = ${applicationId}`);
  const r = res.rows[0];
  return r === undefined
    ? null
    : { state: r.state, title: r.title ?? '', company: r.company ?? '', url: r.url };
}

/** The job and profile an application is for, or null when the application is not visible. */
export async function loadApplicationTarget(
  tx: Tx,
  applicationId: string,
): Promise<{ jobId: string | null; profileId: string | null; state: string } | null> {
  const res = await tx.execute<{ job_id: string | null; profile_id: string | null; state: string }>(
    sql`SELECT job_id, profile_id, state FROM applications WHERE id = ${applicationId}`,
  );
  const r = res.rows[0];
  return r === undefined ? null : { jobId: r.job_id, profileId: r.profile_id, state: r.state };
}
