/**
 * Storage of a person's press of Send in our app (T-1011, ADR-0042). Every function runs in the
 * caller's user transaction (RLS), so the press, the `approve` transition and the audit row commit
 * together. Nothing here decides whether a press is allowed: `pressOffer` (packages/core) does,
 * from facts the caller reads in the same transaction.
 */
import { sql } from 'drizzle-orm';
import { APPROVAL_INPUTS } from './approval-inputs.js';
import { FORM_USABLE_J } from './crawl-detail.js';
import type { Tx } from './tx.js';

export interface PressField {
  readonly signature: string;
  /** The intent of the field's live answer row; null when unmapped or when there is no row. */
  readonly intent: string | null;
  /** A live answer row exists for this field. */
  readonly answered: boolean;
}

export interface PressInputs {
  readonly placementReasons: readonly string[];
  /** null before a draft exists. */
  readonly draftVersion: number | null;
  /** The fingerprint of everything the fill reads, as `applications.approval_inputs` (hex). */
  readonly inputsHex: string;
  /** One entry per field of the stored, usable form; empty when there is none. */
  readonly fields: readonly PressField[];
}

/** What the Send screen is built from; null when the application is not the user's or has no job. */
export async function loadPressInputs(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<PressInputs | null> {
  const head = await tx.execute<{
    reasons: string[] | null;
    version: number | null;
    inputs: string;
  }>(
    sql`SELECT a.placement_reasons AS reasons,
               (SELECT d.version FROM application_drafts d WHERE d.application_id = a.id) AS version,
               encode(${APPROVAL_INPUTS}, 'hex') AS inputs
          FROM applications a JOIN jobs j ON j.id = a.job_id
         WHERE a.id = ${applicationId} AND a.user_id = ${userId}`,
  );
  const h = head.rows[0];
  if (h === undefined) return null;
  const fields = await tx.execute<{ sig: string | null; intent: string | null; answered: boolean }>(
    sql`SELECT s.sig, r.intent, (r.sig IS NOT NULL) AS answered
          FROM (SELECT DISTINCT f.value ->> 'signature' AS sig
                  FROM applications a
                  JOIN jobs j ON j.id = a.job_id
                  JOIN form_schemas fs ON fs.id = j.form_schema_id AND ${FORM_USABLE_J}
                 CROSS JOIN LATERAL jsonb_array_elements(
                       CASE WHEN jsonb_typeof(fs.schema -> 'fields') = 'array'
                            THEN fs.schema -> 'fields' ELSE '[]'::jsonb END) AS f
                 WHERE a.id = ${applicationId} AND a.user_id = ${userId}) s
          LEFT JOIN LATERAL (
                SELECT aa.field_signature AS sig, aa.intent_key AS intent
                  FROM application_answers aa
                 WHERE aa.application_id = ${applicationId} AND aa.user_id = ${userId}
                   AND aa.field_signature = s.sig AND aa.status <> 'superseded'
                 ORDER BY aa.created_at DESC, aa.id DESC LIMIT 1) r ON true
         ORDER BY s.sig`,
  );
  return {
    placementReasons: h.reasons ?? [],
    draftVersion: h.version,
    inputsHex: h.inputs,
    fields: fields.rows.map((r) => ({
      signature: r.sig ?? '',
      intent: r.intent,
      answered: r.answered && r.sig !== null,
    })),
  };
}

/** A statement the person agreed to, word for word as the stored form has it. */
export interface PressStatement {
  readonly key: string;
  readonly text: string;
  readonly options: readonly string[];
  /** SHA-256 (hex) of the text and the options. */
  readonly hash: string;
}

export interface PressRow {
  readonly id: string;
  readonly status: 'pending' | 'consumed' | 'void';
  readonly pressedAt: Date;
  readonly viewHash: string;
}

/** The newest press of the application, or null. */
export async function latestPress(tx: Tx, applicationId: string): Promise<PressRow | null> {
  const res = await tx.execute<{ id: string; status: string; at: string | Date; view: string }>(
    sql`SELECT id, status, pressed_at AS at, encode(view_hash, 'hex') AS view
          FROM send_presses WHERE application_id = ${applicationId}
         ORDER BY pressed_at DESC, id DESC LIMIT 1`,
  );
  const r = res.rows[0];
  return r === undefined
    ? null
    : {
        id: r.id,
        status: r.status as PressRow['status'],
        pressedAt: new Date(r.at),
        viewHash: r.view,
      };
}

export const PRESS_VOID_REASONS = [
  'revised',
  'form_changed',
  'switch_closed',
  'withdrawn',
] as const;
export type PressVoidReason = (typeof PRESS_VOID_REASONS)[number];

/** Voids the pending press of the application, if any. A consumed press is never touched. */
export async function voidPendingPress(
  tx: Tx,
  applicationId: string,
  reason: PressVoidReason,
): Promise<boolean> {
  const res = await tx.execute(
    sql`UPDATE send_presses SET status = 'void', void_reason = ${reason}, settled_at = now()
         WHERE application_id = ${applicationId} AND status = 'pending'`,
  );
  return (res.rowCount ?? 0) > 0;
}

export interface NewPress {
  readonly userId: string;
  readonly applicationId: string;
  readonly client: 'web' | 'mobile';
  readonly draftVersion: number;
  readonly formSchemaId: string;
  readonly viewHash: string;
  readonly statements: readonly PressStatement[];
}

/**
 * Stores the press. Call after the `approve` transition, in its transaction and under the
 * application row lock: `inputs_hash` is copied from the fingerprint that transition stored, so
 * the press and the approval name the same version. Returns null when the application was already
 * sent by a press (the consumed press stands; nothing is written).
 */
export async function insertPress(
  tx: Tx,
  p: NewPress,
): Promise<{ id: string; pressedAt: Date } | null> {
  const sent = await tx.execute(
    sql`SELECT 1 FROM send_presses WHERE application_id = ${p.applicationId} AND status = 'consumed'`,
  );
  if ((sent.rowCount ?? 0) > 0) return null;
  await voidPendingPress(tx, p.applicationId, 'revised');
  const res = await tx.execute<{ id: string; at: string | Date }>(
    sql`INSERT INTO send_presses
          (user_id, application_id, route, client, draft_version, form_schema_id, inputs_hash,
           view_hash, statements)
        SELECT ${p.userId}, a.id, 'runner', ${p.client}, ${p.draftVersion}, ${p.formSchemaId},
               a.approval_inputs, decode(${p.viewHash}, 'hex'), ${JSON.stringify(p.statements)}::jsonb
          FROM applications a
         WHERE a.id = ${p.applicationId} AND a.user_id = ${p.userId}
           AND a.state = 'approved' AND a.approval_inputs IS NOT NULL
        RETURNING id, pressed_at AS at`,
  );
  const r = res.rows[0];
  return r === undefined ? null : { id: r.id, pressedAt: new Date(r.at) };
}
