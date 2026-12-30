/**
 * application_answers repository (T-404 section 5). Call inside withUserTx (RLS) or, from a worker
 * that has no user session, withSystemTx. S3 values are never written here, only references.
 */
import type { Actor, TraceOrigin } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import { reviseIfApproved } from './approval.js';
import type { Tx } from './tx.js';

export type AnswerDecision = 'stored' | 'derive' | 'compose_text' | 'skip_optional' | 'needs_you';
export type AnswerStatus = 'pending' | 'ready' | 'needs_you' | 'superseded';

export interface ApplicationAnswerRow {
  readonly userId: string;
  readonly applicationId: string;
  readonly fieldSignature: string;
  readonly intentKey: string | null;
  readonly decision: AnswerDecision;
  readonly status: AnswerStatus;
  /** Reference for a stored answer; never an S3 value. Exclusive with `value`. */
  readonly answerRef: string | null;
  /** Derived or composed text only. */
  readonly value: string | null;
  readonly factIds: readonly string[];
  /** Issue codes and paths only, never text. */
  readonly validatorReport: unknown;
  readonly promptVersion: string | null;
  /**
   * Who writes the answer. An approved application goes back to review first (T-708 section 11):
   * the approval did not cover this answer. Defaults to the answer-preparation worker.
   */
  readonly actor?: Actor;
  /** Where the write came from (T-805); an approved application moving back to review records it. */
  readonly trace: TraceOrigin;
}

/** The application does not exist or is not the user's. */
export class ApplicationNotOwnedError extends Error {
  constructor() {
    super('application not found for this user');
    this.name = 'ApplicationNotOwnedError';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** One row per (application, field): a re-run replaces the earlier decision. Throws ApplicationNotOwnedError for another user's application. */
export async function saveApplicationAnswer(tx: Tx, row: ApplicationAnswerRow): Promise<void> {
  if (!row.factIds.every((id) => UUID.test(id))) throw new Error('fact ids must be uuids');
  await reviseIfApproved(tx, {
    applicationId: row.applicationId,
    actor: row.actor ?? 'worker:answer_prep',
    reason: 'answers_changed',
    trace: row.trace,
  });
  const factIds = row.factIds.length === 0 ? null : `{${row.factIds.join(',')}}`;
  // The application must be the user's: a foreign key ignores RLS, so ownership is checked here
  // and the row is only written when the application belongs to `userId`.
  const res = await tx.execute(sql`
    INSERT INTO application_answers
      (user_id, application_id, field_signature, intent_key, decision, status, answer_ref, value,
       fact_ids, validator_report, prompt_version)
    SELECT a.user_id, a.id, ${row.fieldSignature}, ${row.intentKey}, ${row.decision},
           ${row.status}, ${row.answerRef}, ${row.value}, ${factIds}::uuid[],
           ${JSON.stringify(row.validatorReport)}::jsonb, ${row.promptVersion}
      FROM applications a
     WHERE a.id = ${row.applicationId} AND a.user_id = ${row.userId}
    ON CONFLICT (application_id, field_signature) DO UPDATE SET
      intent_key = EXCLUDED.intent_key, decision = EXCLUDED.decision, status = EXCLUDED.status,
      answer_ref = EXCLUDED.answer_ref, value = EXCLUDED.value, fact_ids = EXCLUDED.fact_ids,
      validator_report = EXCLUDED.validator_report, prompt_version = EXCLUDED.prompt_version`);
  if ((res.rowCount ?? 0) === 0) throw new ApplicationNotOwnedError();
}

/**
 * The fields the person answered in their own words for this application (the needs-you screen,
 * T-410). Answer preparation leaves these alone when it runs again (T-956): the person is never
 * asked the same question twice for one application.
 */
export async function typedAnswerSignatures(tx: Tx, applicationId: string): Promise<Set<string>> {
  const res = await tx.execute<{ field_signature: string }>(sql`
    SELECT field_signature FROM application_answers
     WHERE application_id = ${applicationId} AND status = 'ready' AND answer_ref IS NULL
       AND value IS NOT NULL AND validator_report->>'source' = 'needs_you'`);
  return new Set(res.rows.map((r) => r.field_signature));
}

export interface ReadyAnswer {
  readonly fieldSignature: string;
  readonly intentKey: string | null;
  readonly decision: AnswerDecision;
  /** For stored answers: the resolver source (account, profile_override, user_answer, pack). */
  readonly source: string | null;
  readonly answerRef: string | null;
  readonly value: string | null;
  readonly factIds: readonly string[];
}

/** What the fill-plan builder reads: rows that are ready to fill. */
export async function loadReadyAnswers(tx: Tx, applicationId: string): Promise<ReadyAnswer[]> {
  const res = await tx.execute<{
    field_signature: string;
    intent_key: string | null;
    decision: AnswerDecision;
    source: string | null;
    answer_ref: string | null;
    value: string | null;
    fact_ids: string[] | null;
  }>(sql`
    SELECT field_signature, intent_key, decision, validator_report->>'source' AS source,
           answer_ref, value, fact_ids
      FROM application_answers
     WHERE application_id = ${applicationId} AND status = 'ready'
     ORDER BY field_signature`);
  return res.rows.map((r) => ({
    fieldSignature: r.field_signature,
    intentKey: r.intent_key,
    decision: r.decision,
    source: r.source,
    answerRef: r.answer_ref,
    value: r.value,
    factIds: r.fact_ids ?? [],
  }));
}
