/**
 * Reads for answer preparation (T-404 run by T-408 part 3a-2). Everything here runs inside the
 * owner's transaction (`withUserTx`) and returns references, never answer values: an S3 answer is
 * only ever named by its row id (`answer:<uuid>`), so it cannot leave the database through this
 * module. Refs use the fill-session grammar (`parseAnswerRef`): `answer:`, `override:`,
 * `account:email|legal_name|phone`, `mail_address:`, `jobs_email:` and `file:`.
 */
import type { TraceOrigin } from '@autopilot/contracts';
import type { IntentInfo, StoredAnswer } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { enqueueOutbox } from './outbox.js';
import { FORM_USABLE_J } from './crawl-detail.js';
import { replyEmailRef } from './mail-addresses.js';
import type { Tx } from './tx.js';

/**
 * States in which answers are prepared: the user reviews them or fills the form themselves. An
 * answer written while `approved` sends the application back to review (T-708).
 */
export const PREPARE_STATES = ['awaiting_review', 'approved', 'manual_prep'] as const;

export interface PrepApplication {
  readonly id: string;
  readonly state: string;
  readonly profileId: string | null;
  readonly jobId: string;
  readonly ats: string;
  /** The job's employer, or null for a job with no company (no saved answer is reused there). */
  readonly companyId: string | null;
  /** The job's stored FormSchema JSON (unparsed), or null when none was recorded. */
  readonly schema: unknown;
  /** T-821 D8: the crawl has not read the form of the listing now stored; `schema` is then null. */
  readonly formBeingRead: boolean;
}

/** The user's application with its job's stored form schema. Null when it is not the user's. */
export async function loadPrepApplication(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<PrepApplication | null> {
  const res = await tx.execute<{
    id: string;
    state: string;
    profile_id: string | null;
    job_id: string;
    ats: string;
    company_id: string | null;
    schema: unknown;
    form_reading: boolean;
  }>(sql`
    SELECT a.id, a.state, a.profile_id, a.job_id, a.ats, j.company_id, fs.schema,
           NOT (${FORM_USABLE_J}) AS form_reading
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      LEFT JOIN form_schemas fs ON fs.id = j.form_schema_id AND ${FORM_USABLE_J}
     WHERE a.id = ${applicationId} AND a.user_id = ${userId}`);
  const r = res.rows[0];
  if (r === undefined) return null;
  return {
    id: r.id,
    state: r.state,
    profileId: r.profile_id,
    jobId: r.job_id,
    ats: r.ats,
    companyId: r.company_id,
    schema: r.schema,
    formBeingRead: r.form_reading,
  };
}

/** What the T-202 resolver needs for one intent, as references only. */
export interface IntentResolverRow {
  readonly info: IntentInfo;
  readonly account?: { readonly ref: string };
  readonly profileOverride?: StoredAnswer;
  readonly userAnswer?: StoredAnswer;
}

type IntentRow = {
  id: string;
  key: string;
  inheritance_rule: string | null;
  risk_class: string | null;
  sensitivity: string | null;
};

/** Fail closed: an unknown rule is account-only, unknown risk is risky, unknown sensitivity S3. */
export function intentInfoOf(row: {
  key: string;
  inheritance_rule: string | null;
  risk_class: string | null;
  sensitivity: string | null;
}): IntentInfo {
  const r = row.inheritance_rule;
  const s = row.sensitivity;
  return {
    key: row.key,
    rule: r === 'profile_overridable' || r === 'user_only' ? r : 'account_only',
    risk: row.risk_class === 'standard' ? 'standard' : 'risky',
    sensitivity: s === 'S0' || s === 'S1' || s === 'S2' ? s : 'S3',
  };
}

/** Intents answered from the users row; the ref names the column, never its value. */
const ACCOUNT_FIELDS = { email: 'email', legal_name: 'legal_name', phone: 'phone' } as const;

function sourceOf(s: string | null): StoredAnswer['source'] {
  return s === 'pack' || s === 'composed' ? s : 'user';
}

/** The rows the resolver needs: intents, the user's answers and overrides, account fields, newest resume. */
async function queryResolverInputs(tx: Tx, userId: string, profileId: string | null) {
  const intents = await tx.execute<IntentRow>(sql`
    SELECT DISTINCT ON (key) id, key, inheritance_rule, risk_class, sensitivity
      FROM question_intents ORDER BY key, version DESC NULLS LAST, id`);
  const answers = await tx.execute<{
    id: string;
    intent_id: string;
    source: string | null;
    confirmed_at: Date | null;
  }>(sql`
    SELECT DISTINCT ON (intent_id) id, intent_id, source, confirmed_at
      FROM answers
     WHERE user_id = ${userId} AND intent_id IS NOT NULL
       AND (value IS NOT NULL OR enc_value IS NOT NULL)
     ORDER BY intent_id, confirmed_at DESC NULLS LAST, id`);
  const overrides =
    profileId === null
      ? { rows: [] as { id: string; intent_id: string; confirmed_at: Date | null }[] }
      : await tx.execute<{ id: string; intent_id: string; confirmed_at: Date | null }>(sql`
          SELECT DISTINCT ON (intent_id) id, intent_id, confirmed_at
            FROM profile_answer_overrides
           WHERE user_id = ${userId} AND profile_id = ${profileId}
             AND (value IS NOT NULL OR enc_value IS NOT NULL)
           ORDER BY intent_id, confirmed_at DESC NULLS LAST, id`);
  const [user] = (
    await tx.execute<{ email: boolean; legal_name: boolean; phone: boolean }>(sql`
      SELECT email IS NOT NULL AS email, legal_name IS NOT NULL AS legal_name,
             phone IS NOT NULL AS phone
        FROM users WHERE id = ${userId}`)
  ).rows;
  const [resume] = (
    await tx.execute<{ id: string; created_at: Date }>(sql`
      SELECT id, created_at FROM files
       WHERE user_id = ${userId} AND purpose = 'resume' AND scan_status = 'clean'
         AND mime_sniffed IS NOT NULL AND size_bytes IS NOT NULL
       ORDER BY created_at DESC, id LIMIT 1`)
  ).rows;
  return { intents, answers, overrides, user, resume };
}

/**
 * Resolver input per intent key (latest version of each intent). Only rows that hold a value (plain
 * or encrypted) count. The `resume` intent resolves to the user's newest clean resume file, and
 * `email` to the address the person chose for employers' replies (T-1014).
 */
export async function loadResolverInputs(
  tx: Tx,
  userId: string,
  application: {
    readonly profileId: string | null;
    readonly ats: string;
    readonly jobId: string;
  },
): Promise<Map<string, IntentResolverRow>> {
  const { intents, answers, overrides, user, resume } = await queryResolverInputs(
    tx,
    userId,
    application.profileId,
  );
  const replyEmail = await replyEmailRef(tx, userId, application);
  const answerBy = new Map(answers.rows.map((a) => [a.intent_id, a]));
  const overrideBy = new Map(overrides.rows.map((o) => [o.intent_id, o]));
  const out = new Map<string, IntentResolverRow>();
  for (const row of intents.rows) {
    const info = intentInfoOf(row);
    const ans = answerBy.get(row.id);
    const ovr = overrideBy.get(row.id);
    const field = ACCOUNT_FIELDS[row.key as keyof typeof ACCOUNT_FIELDS] as
      keyof typeof ACCOUNT_FIELDS | undefined;
    const accountRef =
      field !== undefined && user?.[field] === true
        ? field === 'email' && replyEmail !== null
          ? replyEmail
          : `account:${field}`
        : ans !== undefined
          ? `answer:${ans.id}`
          : undefined;
    const userAnswer: StoredAnswer | undefined =
      ans !== undefined
        ? { ref: `answer:${ans.id}`, confirmedAt: ans.confirmed_at, source: sourceOf(ans.source) }
        : row.key === 'resume' && resume !== undefined
          ? { ref: `file:${resume.id}`, confirmedAt: resume.created_at, source: 'user' }
          : undefined;
    out.set(row.key, {
      info,
      ...(accountRef === undefined ? {} : { account: { ref: accountRef } }),
      ...(ovr === undefined
        ? {}
        : {
            profileOverride: {
              ref: `override:${ovr.id}`,
              confirmedAt: ovr.confirmed_at,
              source: 'user' as const,
            },
          }),
      ...(userAnswer === undefined ? {} : { userAnswer }),
    });
  }
  return out;
}

export type PrepRequestResult = 'queued' | 'unchanged' | 'not_found' | 'not_ready';

/**
 * The user asks to prepare an application's answers again. The outbox key names the latest
 * application event and the newest change to the user's stored answers, overrides and resume
 * files, so asking twice with nothing changed queues nothing (and spends no model budget).
 */
export async function requestAnswerPrep(
  tx: Tx,
  userId: string,
  applicationId: string,
  trace: TraceOrigin,
): Promise<PrepRequestResult> {
  const res = await tx.execute<{ state: string; event_id: string | null; inputs_at: string }>(sql`
    SELECT a.state,
           (SELECT e.id FROM application_events e WHERE e.application_id = a.id
             ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS event_id,
           (SELECT floor(extract(epoch FROM greatest(
              (SELECT max(updated_at) FROM answers WHERE user_id = ${userId}),
              (SELECT max(updated_at) FROM profile_answer_overrides
                WHERE user_id = ${userId} AND profile_id = a.profile_id),
              (SELECT max(updated_at) FROM files WHERE user_id = ${userId} AND purpose = 'resume'),
              'epoch'::timestamptz)) * 1000)::bigint)::text AS inputs_at
      FROM applications a
     WHERE a.id = ${applicationId} AND a.user_id = ${userId}
     FOR UPDATE`);
  const r = res.rows[0];
  if (r === undefined) return 'not_found';
  if (!(PREPARE_STATES as readonly string[]).includes(r.state)) return 'not_ready';
  const idempotencyKey = `prepare:${applicationId}:${r.event_id ?? 'none'}:${r.inputs_at}`;
  const inserted = await enqueueOutbox(tx, {
    userId,
    topic: 'workflow.prepare_answers',
    payload: { applicationId, userId },
    trace,
    idempotencyKey,
  });
  return inserted ? 'queued' : 'unchanged';
}
