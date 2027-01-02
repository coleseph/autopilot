/**
 * Building one application's FillPlan from its ready answers (T-408 section 6, shared with the
 * Auto runner's bundle in T-409).
 *
 * S3 answers are decrypted only for fields mapped exactly (vendor name or reviewed mapping), each
 * decrypt audited as `answers.s3_fill_read` in the transaction that reads it. Callers get the
 * user's data key from the keyring before opening the transaction (KMS is I/O).
 */
import {
  buildFillPlan,
  fillContextFromAnswers,
  type CachedMapping,
  type FileHandle,
  type FillContext,
  type FillPlan,
  type FormSchema,
  type RefValue,
} from '@autopilot/ats-core';
import type { UserKey } from '@autopilot/crypto';
import {
  decryptField,
  isReplyAddressRef,
  loadFileRows,
  loadReadyAnswers,
  loadRefRows,
  lookupFieldMappings,
  PLAIN_EMAIL_REF,
  type ReadyAnswer,
  type RefRow,
  type Tx,
} from '@autopilot/db';
import { intentByKey } from '@autopilot/intents';
import { writeAudit } from '@autopilot/observability';

function mappingMap(rows: Awaited<ReturnType<typeof lookupFieldMappings>>) {
  const out = new Map<string, CachedMapping>();
  for (const r of rows) {
    const prev = out.get(r.signature);
    // A reviewed row wins; otherwise keep the first (oldest).
    if (prev === undefined || (!prev.reviewed && r.reviewed)) out.set(r.signature, r);
  }
  return out;
}

/** S3 by the taxonomy; a key it does not know counts as S3. */
function isS3Intent(key: string): boolean {
  const def = intentByKey(key);
  return def === undefined || def.sensitivity === 'S3';
}

/** Refs of answers whose field mapping is exact: the only refs an S3 value may come from. */
function exactRefs(
  schema: FormSchema,
  answers: readonly ReadyAnswer[],
  mappings: Map<string, CachedMapping>,
) {
  const ctx = fillContextFromAnswers(schema, answers, {
    mappings,
    refs: new Map(),
    files: new Map(),
    isS3Intent,
  });
  const out = new Set<string>();
  for (const a of ctx.answers.values()) {
    if (a.exact && a.prepared.kind === 'ref') out.add(a.prepared.ref);
  }
  return out;
}

async function decryptRefs(
  tx: Tx,
  userId: string,
  key: UserKey,
  rows: readonly RefRow[],
  allowedS3: ReadonlySet<string>,
): Promise<Map<string, RefValue>> {
  const refs = new Map<string, RefValue>();
  for (const r of rows) {
    if (r.enc !== null) {
      // T-1014: the person's own address for replies is sealed, and S2 as their plain one is.
      if (r.enc.at.table === 'mail_addresses') {
        const value = decryptField<string>(key, r.enc.at, r.enc.ciphertext);
        refs.set(r.ref, { value, sensitivity: r.sensitivity, intent: r.intentKey });
        continue;
      }
      if (r.sensitivity !== 'S3' || !allowedS3.has(r.ref)) continue;
      // Audited in the transaction that reads it; a failed audit write aborts the plan.
      await writeAudit(tx, {
        userId,
        actor: `user:${userId}`,
        action: 'answers.s3_fill_read',
        target: { type: 'answer', id: r.enc.at.rowId },
      });
      const value = decryptField<string | string[]>(key, r.enc.at, r.enc.ciphertext);
      refs.set(r.ref, { value, sensitivity: 'S3', intent: r.intentKey });
    } else if (r.value !== null && r.sensitivity !== 'S3') {
      refs.set(r.ref, { value: r.value, sensitivity: r.sensitivity, intent: r.intentKey });
    }
  }
  return refs;
}

/** Everything the plan reads, in one RLS transaction: answers, mappings, refs (S3 audited), files. */
export async function planInTx(
  tx: Tx,
  userId: string,
  applicationId: string,
  formSchema: FormSchema,
  key: UserKey,
  opts: PlanOptions = {},
): Promise<FillPlan> {
  return (await planWithContext(tx, userId, applicationId, formSchema, key, opts)).plan;
}

export interface PlanOptions {
  /**
   * The tailored resume (T-704 §8) in place of every uploaded resume the answers attach. `null`
   * drops them instead: a tailored resume that could not be rendered is never swapped for the
   * old upload, so a required resume field becomes needs-you.
   */
  readonly resume?: FileHandle | null;
  /**
   * True for the in-app send (T-969 D12): no S3 answer is opened at all, so none can reach the copy.
   * An optional field with such an answer stays empty, a required one becomes needs-you.
   */
  readonly withoutS3?: boolean;
}

export interface PlanWithContext {
  readonly plan: FillPlan;
  readonly ctx: FillContext;
  /** The plain address for each field that carries another one: used once, when the form refuses it. */
  readonly fallbacks: readonly { readonly signature: string; readonly value: string }[];
}

/** Everything the plan reads, in one RLS transaction, returning the context too (the Auto preflight reads its trust levels). */
export async function planWithContext(
  tx: Tx,
  userId: string,
  applicationId: string,
  formSchema: FormSchema,
  key: UserKey,
  opts: PlanOptions = {},
): Promise<PlanWithContext> {
  const answers = await loadReadyAnswers(tx, applicationId);
  const mappings = mappingMap(
    await lookupFieldMappings(
      tx,
      formSchema.fields.map((f) => f.signature),
    ),
  );
  const ours = answers.filter((a) => isReplyAddressRef(a.answerRef));
  const refList = answers.flatMap((a) => (a.answerRef === null ? [] : [a.answerRef]));
  if (ours.length > 0) refList.push(PLAIN_EMAIL_REF);
  const rows = await loadRefRows(tx, userId, refList);
  const fileRows = await loadFileRows(tx, userId, refList);
  const s3 = opts.withoutS3 === true ? new Set<string>() : exactRefs(formSchema, answers, mappings);
  const refs = await decryptRefs(tx, userId, key, rows, s3);
  const override = opts.resume;
  const files = new Map<string, FileHandle>(
    fileRows.flatMap((f): [string, FileHandle][] =>
      override === undefined
        ? [[f.ref, { fileId: f.fileId, name: f.name, mimeType: f.mimeType, size: f.size }]]
        : override === null
          ? []
          : [[f.ref, override]],
    ),
  );
  const ctx = fillContextFromAnswers(formSchema, answers, { mappings, refs, files, isS3Intent });
  const plan = buildFillPlan(formSchema, ctx);
  const plain = refs.get(PLAIN_EMAIL_REF)?.value;
  const typed = new Set(plan.ops.flatMap((o) => (o.kind === 'type' ? [o.signature] : [])));
  const fallbacks =
    typeof plain === 'string'
      ? ours.flatMap(({ fieldSignature: signature }) =>
          typed.has(signature) ? [{ signature, value: plain }] : [],
        )
      : [];
  return { plan, ctx, fallbacks };
}
