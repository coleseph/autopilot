/**
 * Needs-you queue repository (T-410). An item is either a form field the system could not answer
 * (`field`, raised by answer preparation, T-404) or a whole application paused for the user
 * (`application`, raised by `waitForUser` with the id of the workflow that waits on it).
 *
 * Resolving the last open item of an application in `needs_you` resumes it: through the waiting
 * workflow (an outbox message, so the workflow applies the transition itself) or, when no workflow
 * waits, by applying `resolve_needs_you` here. Every function runs in the caller's RLS transaction.
 */
import type { Actor, TraceOrigin } from '@autopilot/contracts';
import { InvalidTransitionError } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { saveApplicationAnswer } from './application-answers.js';
import { applyTransition } from './applications.js';
import {
  NeedsYouConflictError,
  savableQuestion,
  type SavableQuestion,
} from './needs-you-question.js';
import { offersReuseChoice, optionsOf } from './needs-you-context.js';

export { NeedsYouConflictError };
import { enqueueOutbox } from './outbox.js';
import type { Tx } from './tx.js';

export type NeedsYouKind = 'field' | 'application';
export type NeedsYouResolutionKind = 'answered_saved' | 'answered_once' | 'done' | 'withdrawn';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const REASON = /^[a-z][a-z0-9_]{0,40}$/u;
const MAX_OPTIONS = 50;

export interface RaiseFieldItem {
  readonly userId: string;
  readonly applicationId: string;
  readonly fieldSignature: string;
  readonly intentKey: string | null;
  /** Closed reason code from T-404 (unknown_question, option_unmapped, compose_failed, ...). */
  readonly reason: string;
  readonly questionText: string;
  /** Normalized question text, kept for the intent observation written on save. */
  readonly normalizedQuestion: string;
  readonly options: readonly string[];
  readonly suggestedAnswer: string | null;
  readonly suggestedFactIds: readonly string[];
  /** T-956: an unmapped question's key input (intents askedFieldOf); S1, never an answer. */
  readonly askedField?: unknown;
}

interface IntentFlags {
  readonly id: string;
  readonly risky: boolean;
  readonly s3: boolean;
}

async function intentFlags(tx: Tx, key: string | null): Promise<IntentFlags | null> {
  if (key === null) return null;
  const res = await tx.execute<{
    id: string;
    risk_class: string | null;
    sensitivity: string | null;
  }>(
    sql`SELECT id, risk_class, sensitivity FROM question_intents
         WHERE key = ${key} ORDER BY version DESC NULLS LAST LIMIT 1`,
  );
  const row = res.rows[0];
  if (row === undefined) return null;
  return { id: row.id, risky: row.risk_class === 'risky', s3: row.sensitivity === 'S3' };
}

function uuidArray(ids: readonly string[]): string | null {
  if (!ids.every((id) => UUID.test(id))) throw new Error('fact ids must be uuids');
  return ids.length === 0 ? null : `{${ids.join(',')}}`;
}

/**
 * Raise (or refresh) the open item for one form field. A re-run of answer preparation updates the
 * same open item instead of adding a second one. A suggestion is never kept for a risky or S3
 * intent (register rule for `suggested_answer`).
 */
export async function raiseFieldNeedsYou(tx: Tx, item: RaiseFieldItem): Promise<string> {
  if (!REASON.test(item.reason)) throw new Error('reason must be a code');
  const intent = await intentFlags(tx, item.intentKey);
  const noSuggestion = intent !== null && (intent.risky || intent.s3);
  const suggestion = noSuggestion ? null : item.suggestedAnswer;
  const factIds = uuidArray(noSuggestion ? [] : item.suggestedFactIds);
  const context = {
    options: item.options.slice(0, MAX_OPTIONS),
    normalizedQuestion: item.normalizedQuestion,
    ...(item.askedField === undefined ? {} : { askedField: item.askedField }),
  };
  const res = await tx.execute<{ id: string }>(sql`
    INSERT INTO needs_you_items
      (user_id, application_id, kind, reason, question_text, context, suggested_answer,
       suggested_fact_ids, field_signature, intent_key)
    SELECT ${item.userId}, a.id, 'field', ${item.reason}, ${item.questionText},
           ${JSON.stringify(context)}::jsonb, ${suggestion}, ${factIds}::uuid[],
           ${item.fieldSignature}, ${item.intentKey}
      FROM applications a WHERE a.id = ${item.applicationId} AND a.user_id = ${item.userId}
    ON CONFLICT (application_id, field_signature) WHERE resolved_at IS NULL AND kind = 'field'
    DO UPDATE SET reason = EXCLUDED.reason, question_text = EXCLUDED.question_text,
      context = EXCLUDED.context, suggested_answer = EXCLUDED.suggested_answer,
      suggested_fact_ids = EXCLUDED.suggested_fact_ids, intent_key = EXCLUDED.intent_key
    RETURNING id`);
  const id = res.rows[0]?.id;
  if (id === undefined) throw new Error('needs-you item was not stored');
  return id;
}

/** Raise the open application item a waiting workflow listens on. Idempotent per application. */
export async function raiseApplicationNeedsYou(
  tx: Tx,
  item: {
    readonly userId: string;
    readonly applicationId: string;
    readonly reason: string;
    /** Null when no workflow waits: resolving the item then applies `resolve_needs_you` itself. */
    readonly workflowId: string | null;
  },
): Promise<string> {
  if (!REASON.test(item.reason)) throw new Error('reason must be a code');
  const res = await tx.execute<{ id: string }>(sql`
    INSERT INTO needs_you_items (user_id, application_id, kind, reason, workflow_id)
    SELECT ${item.userId}, a.id, 'application', ${item.reason}, ${item.workflowId}
      FROM applications a WHERE a.id = ${item.applicationId} AND a.user_id = ${item.userId}
    ON CONFLICT (application_id) WHERE resolved_at IS NULL AND kind = 'application'
    DO UPDATE SET reason = EXCLUDED.reason, workflow_id = EXCLUDED.workflow_id
    RETURNING id`);
  const id = res.rows[0]?.id;
  if (id === undefined) throw new Error('needs-you item was not stored');
  return id;
}

export interface NeedsYouFact {
  readonly id: string;
  readonly text: string;
}

export interface NeedsYouView {
  readonly id: string;
  readonly applicationId: string;
  readonly kind: NeedsYouKind;
  readonly reason: string;
  readonly questionText: string | null;
  readonly options: readonly string[];
  readonly intentKey: string | null;
  readonly suggestion: { readonly text: string; readonly facts: readonly NeedsYouFact[] } | null;
  readonly job: { readonly title: string; readonly company: string | null } | null;
  /** The answer may go to the answer bank: a known intent that is not S3 and not asked per company. */
  readonly canSave: boolean;
  /** T-956: "use for every employer" may be offered with a saved answer (offersReuseChoice). */
  readonly reuseChoice: boolean;
  /** An S3 question: answered on the self-ID screen (encrypted), never typed here. */
  readonly sensitive: boolean;
  readonly createdAt: Date;
}

type ViewRow = {
  id: string;
  application_id: string;
  kind: NeedsYouKind;
  reason: string | null;
  question_text: string | null;
  context: { options?: unknown; askedField?: unknown } | null;
  intent_key: string | null;
  suggested_answer: string | null;
  suggested_fact_ids: string[] | null;
  job_title: string | null;
  company_name: string | null;
  sensitivity: string | null;
  intent_id: string | null;
  created_at: Date | string;
};

const VIEW_SELECT = sql`
  SELECT n.id, n.application_id, n.kind, n.reason, n.question_text, n.context, n.intent_key,
         n.suggested_answer, n.suggested_fact_ids, n.created_at,
         j.title AS job_title, c.name AS company_name,
         qi.id AS intent_id, qi.sensitivity
    FROM needs_you_items n
    JOIN applications a ON a.id = n.application_id
    LEFT JOIN jobs j ON j.id = a.job_id
    LEFT JOIN companies c ON c.id = j.company_id
    LEFT JOIN LATERAL (
      SELECT id, sensitivity FROM question_intents
       WHERE key = n.intent_key ORDER BY version DESC NULLS LAST LIMIT 1
    ) qi ON true`;

async function factsById(tx: Tx, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const res = await tx.execute<{ id: string; text: string | null }>(
    sql`SELECT id, text FROM experience_facts
         WHERE id = ANY(${uuidArray(ids)}::uuid[]) AND never_use = false`,
  );
  return new Map(res.rows.flatMap((r) => (r.text === null ? [] : [[r.id, r.text] as const])));
}

async function toViews(tx: Tx, rows: readonly ViewRow[]): Promise<NeedsYouView[]> {
  const facts = await factsById(tx, [...new Set(rows.flatMap((r) => r.suggested_fact_ids ?? []))]);
  return rows.map((r) => ({
    id: r.id,
    applicationId: r.application_id,
    kind: r.kind,
    reason: r.reason ?? 'unknown',
    questionText: r.question_text,
    options: optionsOf(r.context),
    intentKey: r.intent_key,
    suggestion:
      r.suggested_answer === null
        ? null
        : {
            text: r.suggested_answer,
            facts: (r.suggested_fact_ids ?? []).flatMap((id) => {
              const text = facts.get(id);
              return text === undefined ? [] : [{ id, text }];
            }),
          },
    job: r.job_title === null ? null : { title: r.job_title, company: r.company_name },
    // A mapped answer saves to the bank; a plain question to the ask-once store (T-956).
    canSave:
      r.kind === 'field' &&
      r.reason !== 'per_company' &&
      (r.intent_id !== null
        ? r.sensitivity !== 'S3'
        : r.intent_key === null && r.context?.askedField !== undefined),
    sensitive: r.kind === 'field' && r.sensitivity === 'S3',
    reuseChoice: offersReuseChoice(r.kind, r.reason, r.intent_key, r.context),
    createdAt: new Date(r.created_at),
  }));
}

/** Open items, oldest first (the order they blocked work in). */
export async function listOpenNeedsYou(tx: Tx, limit = 100, offset = 0): Promise<NeedsYouView[]> {
  const res = await tx.execute<ViewRow>(sql`${VIEW_SELECT}
    WHERE n.resolved_at IS NULL ORDER BY n.created_at, n.id LIMIT ${Math.min(Math.max(limit, 1), 200)} OFFSET ${Math.max(offset, 0)}`);
  return toViews(tx, res.rows);
}

/** The workflow an application item names (`waitForUser`), for the resolution forwarder. */
export async function waitingWorkflowOf(tx: Tx, itemId: string): Promise<string | null> {
  const res = await tx.execute<{ workflow_id: string | null }>(
    sql`SELECT workflow_id FROM needs_you_items WHERE id = ${itemId} AND kind = 'application'`,
  );
  return res.rows[0]?.workflow_id ?? null;
}

/** Ownership check for owner routes: RLS hides other users' rows. */
export async function needsYouItemExists(tx: Tx, itemId: string): Promise<boolean> {
  if (!UUID.test(itemId)) return false;
  const res = await tx.execute<{ one: number }>(
    sql`SELECT 1 AS one FROM needs_you_items WHERE id = ${itemId}`,
  );
  return res.rows.length > 0;
}

export type NeedsYouAction =
  | { readonly action: 'answer'; readonly text: string; readonly save: boolean }
  | { readonly action: 'done' }
  | { readonly action: 'withdraw' };

export type SettleOutcome = 'waiting' | 'resuming' | 'resumed' | 'withdrawn' | 'none';

type LockedItem = {
  id: string;
  user_id: string;
  application_id: string;
  kind: NeedsYouKind;
  reason: string | null;
  field_signature: string | null;
  intent_key: string | null;
  question_text: string | null;
  context: { normalizedQuestion?: unknown; askedField?: unknown } | null;
  resolved_at: Date | null;
};

export interface ResolveInput {
  readonly itemId: string;
  readonly actor: Actor;
  readonly trace: TraceOrigin;
  readonly resolution: NeedsYouAction;
}

export interface ResolveResult {
  readonly itemId: string;
  readonly applicationId: string;
  readonly kind: NeedsYouResolutionKind;
  readonly outcome: SettleOutcome;
  /** Set when the answer may be saved to the bank (the caller writes `answers`). */
  readonly intentKey: string | null;
  /** T-956: a saved answer to a plain question; the caller writes it via the intents store. */
  readonly question: SavableQuestion | null;
}

/**
 * Resolve one item. A field answer becomes the application's answer for that field (ready to
 * fill); a saved answer also records a user-confirmed intent observation. The caller writes the
 * answer bank row itself (answers service validation), in the same transaction.
 */
export async function resolveNeedsYouItem(tx: Tx, input: ResolveInput): Promise<ResolveResult> {
  const res = await tx.execute<LockedItem>(sql`
    SELECT id, user_id, application_id, kind, reason, field_signature, intent_key, question_text,
           context, resolved_at
      FROM needs_you_items WHERE id = ${input.itemId} FOR UPDATE`);
  const item = res.rows[0];
  if (item === undefined) throw new NeedsYouConflictError('not_found');
  if (item.resolved_at !== null) throw new NeedsYouConflictError('already_resolved');
  const r = input.resolution;
  let kind: NeedsYouResolutionKind;
  let stored: string | null = null;
  let question: ResolveResult['question'] = null;
  // An S3 answer (EEO, disability, veteran, ...) is stored only on the self-ID screen, encrypted,
  // and filled by reference: never as text here (application_answers.value is S2).
  const sensitive = item.kind === 'field' && (await intentFlags(tx, item.intent_key))?.s3 === true;
  if (r.action === 'answer') {
    if (item.kind !== 'field' || item.field_signature === null)
      throw new NeedsYouConflictError('wrong_kind');
    if (sensitive) throw new NeedsYouConflictError('sensitive_answer');
    kind = r.save ? 'answered_saved' : 'answered_once';
    if (r.save && item.intent_key === null) {
      question = await savableQuestion(tx, {
        applicationId: item.application_id,
        reason: item.reason,
        askedField: item.context?.askedField,
      });
    } else if (r.save) await recordObservation(tx, item);
    await saveApplicationAnswer(tx, {
      userId: item.user_id,
      applicationId: item.application_id,
      fieldSignature: item.field_signature,
      intentKey: item.intent_key,
      decision: 'stored',
      status: 'ready',
      answerRef: null,
      value: r.text,
      factIds: [],
      validatorReport: { source: 'needs_you', mode: kind },
      promptVersion: null,
      actor: `user:${item.user_id}`,
      trace: input.trace,
    });
    stored = r.text;
  } else if (r.action === 'done') {
    // Application items, and S3 fields the user has answered on the self-ID screen.
    if (item.kind !== 'application' && !sensitive) throw new NeedsYouConflictError('wrong_kind');
    kind = 'done';
  } else {
    kind = 'withdrawn';
  }
  await tx.execute(sql`
    UPDATE needs_you_items SET resolved_at = now(), resolution_kind = ${kind}, resolution = ${stored}
     WHERE id = ${item.id}`);
  if (kind === 'withdrawn') {
    await tx.execute(sql`
      UPDATE needs_you_items SET resolved_at = now(), resolution_kind = 'withdrawn'
       WHERE application_id = ${item.application_id} AND resolved_at IS NULL`);
  }
  const outcome = await settleApplication(tx, {
    itemId: item.id,
    userId: item.user_id,
    applicationId: item.application_id,
    withdraw: kind === 'withdrawn',
    actor: input.actor,
    trace: input.trace,
  });
  return {
    itemId: item.id,
    applicationId: item.application_id,
    kind,
    outcome,
    intentKey: kind === 'answered_saved' ? item.intent_key : null,
    question,
  };
}

async function recordObservation(tx: Tx, item: LockedItem): Promise<void> {
  const intent = await intentFlags(tx, item.intent_key);
  if (intent === null || intent.s3 || item.reason === 'per_company')
    throw new NeedsYouConflictError('cannot_save');
  const normalized = item.context?.normalizedQuestion;
  await tx.execute(sql`
    INSERT INTO question_observations
      (user_id, application_id, ats, raw_text, normalized_text, intent_id, confidence, method)
    SELECT ${item.user_id}, a.id, a.ats, ${item.question_text ?? ''},
           ${typeof normalized === 'string' ? normalized : ''}, ${intent.id}, 1, 'user'
      FROM applications a WHERE a.id = ${item.application_id}`);
}

/**
 * After an item closes: once nothing is open and the application is paused in `needs_you`, hand
 * the resolution to the workflow that paused it (raised its application item after the latest
 * entry into needs_you), or apply the transition directly when none waits.
 */
async function settleApplication(
  tx: Tx,
  s: {
    itemId: string;
    userId: string;
    applicationId: string;
    withdraw: boolean;
    actor: Actor;
    trace: TraceOrigin;
  },
): Promise<SettleOutcome> {
  const open = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM needs_you_items
     WHERE application_id = ${s.applicationId} AND resolved_at IS NULL`);
  if ((open.rows[0]?.n ?? 0) > 0) return 'waiting';
  const head = await tx.execute<{ state: string }>(
    sql`SELECT state FROM applications WHERE id = ${s.applicationId} FOR UPDATE`,
  );
  const state = head.rows[0]?.state;
  if (state === undefined) return 'none';
  if (state !== 'needs_you') return s.withdraw ? withdrawDirectly(tx, s) : 'none';
  const waiting = await tx.execute<{ id: string }>(sql`
    SELECT n.id FROM needs_you_items n
     WHERE n.application_id = ${s.applicationId} AND n.workflow_id IS NOT NULL
       AND n.created_at >= (SELECT max(e.created_at) FROM application_events e
                             WHERE e.application_id = ${s.applicationId}
                               AND e.to_state = 'needs_you')
     ORDER BY n.created_at DESC LIMIT 1`);
  const waitingItem = waiting.rows[0]?.id;
  if (waitingItem !== undefined) {
    await enqueueOutbox(tx, {
      userId: s.userId,
      topic: 'workflow.needs_you_resolved',
      payload: {
        applicationId: s.applicationId,
        userId: s.userId,
        itemId: waitingItem,
        resolution: s.withdraw ? 'withdraw' : 'resolved',
      },
      trace: s.trace,
      idempotencyKey: `needs_you:${s.itemId}`,
    });
    return 'resuming';
  }
  if (s.withdraw) return withdrawDirectly(tx, s);
  await applyTransition(tx, {
    applicationId: s.applicationId,
    event: 'resolve_needs_you',
    actor: s.actor,
    reason: 'user_action',
    trace: s.trace,
  });
  return 'resumed';
}

async function withdrawDirectly(
  tx: Tx,
  s: { applicationId: string; actor: Actor; trace: TraceOrigin },
): Promise<SettleOutcome> {
  try {
    await applyTransition(tx, {
      applicationId: s.applicationId,
      event: 'withdraw',
      actor: s.actor,
      reason: 'user_action',
      trace: s.trace,
    });
    return 'withdrawn';
  } catch (err) {
    if (err instanceof InvalidTransitionError) return 'none';
    throw err;
  }
}
