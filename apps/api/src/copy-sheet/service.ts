/**
 * The Manual-lane copy sheet (T-732 §3, §4).
 *
 * - The sheet is served only in `manual_prep`. It never carries an S3 value: sensitive rows (S3 by
 *   the intent catalog, an intent the catalog does not know, or a self-ID question) come back as
 *   `hidden` with their label only.
 * - `field` returns one hidden row's value. It draws on the hourly reveal budget shared with
 *   `selfId.get` before the user's key is fetched, and audits `answers.s3.view` in the transaction
 *   that decrypts; a failed audit write aborts the read. The value goes only into the response.
 * - Nothing here calls a model: this module may not import `@autopilot/llm-gateway` (boundaries).
 */
import { AppError, type CopySheetView } from '@autopilot/contracts';
import { selfIdQuestion } from '@autopilot/core';
import {
  decryptField,
  listReviewAnswers,
  loadApplicationDraft,
  loadCopySheetTarget,
  loadFileRows,
  loadRefRows,
  type FileRow,
  type RefRow,
  type ReviewAnswerRow,
  type Tx,
} from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import type { RevealBudget } from '../answers/reveal-budget';
import type { KeyProvider } from '../answers/types';

/** Structural copies of deps.UserTx and deps.Database: importing deps would reach every service, model gateway included. */
type UserTx = object;
interface Database {
  withUserTx<T>(userId: string, fn: (tx: UserTx) => Promise<T>): Promise<T>;
}

const db = (tx: UserTx): Tx => tx as Tx;

type Row = CopySheetView['rows'][number];

export interface CopySheetService {
  /** The sheet; 404 when the application has no draft yet, 409 outside `manual_prep`. */
  sheet(tx: UserTx, userId: string, applicationId: string): Promise<CopySheetView>;
  /** One hidden (S3) row's value for its owner; 404 for any other row. */
  field(userId: string, applicationId: string, fieldId: string): Promise<string>;
}

export interface CopySheetServiceOptions {
  readonly db: Database;
  readonly keys: KeyProvider;
  readonly reveals: RevealBudget;
}

const notManual = (state: string) =>
  new AppError('conflict', 'The copy sheet is only for applications you submit yourself', [
    { path: 'state', code: state },
  ]);

const isSensitive = (r: ReviewAnswerRow): boolean =>
  r.sensitive || (r.intentKey !== null && selfIdQuestion(r.intentKey) !== undefined);

const needsYou = (r: ReviewAnswerRow): boolean =>
  r.status !== 'ready' || r.decision === 'needs_you';

function httpUrl(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

function toRows(
  answers: readonly ReviewAnswerRow[],
  labels: Readonly<Record<string, string>>,
  refRows: ReadonlyMap<string, RefRow>,
  fileRows: ReadonlyMap<string, FileRow>,
): Row[] {
  return answers.map((a): Row => {
    const base = { fieldId: a.id, label: labels[a.fieldSignature] ?? 'Question' };
    if (isSensitive(a)) return { kind: 'hidden', ...base, intentKey: a.intentKey };
    if (needsYou(a)) return { kind: 'needs_you', ...base };
    if (a.value !== null) return { kind: 'text', ...base, value: a.value };
    const file = a.answerRef === null ? undefined : fileRows.get(a.answerRef);
    if (file !== undefined) return { kind: 'file', ...base, name: file.name };
    const ref = a.answerRef === null ? undefined : refRows.get(a.answerRef);
    // A reference that resolves to ciphertext or an S3 row stays hidden, whatever its intent says.
    if (ref !== undefined && (ref.enc !== null || ref.sensitivity === 'S3'))
      return { kind: 'hidden', ...base, intentKey: a.intentKey };
    if (ref?.value != null) return { kind: 'text', ...base, value: ref.value };
    return { kind: 'needs_you', ...base };
  });
}

async function manualTarget(tx: Tx, applicationId: string) {
  const target = await loadCopySheetTarget(tx, applicationId);
  if (target === null) throw new AppError('not_found', 'Not found');
  if (target.state !== 'manual_prep') throw notManual(target.state);
  return target;
}

export function createCopySheetService(opts: CopySheetServiceOptions): CopySheetService {
  return {
    async sheet(t, userId, applicationId) {
      const tx = db(t);
      const target = await manualTarget(tx, applicationId);
      const draft = await loadApplicationDraft(tx, applicationId);
      if (draft === null) throw new AppError('not_found', 'No answers prepared yet');
      const answers = await listReviewAnswers(tx, applicationId);
      const plain = answers.filter((a) => !isSensitive(a) && !needsYou(a));
      const refs = plain.flatMap((a) =>
        a.value === null && a.answerRef !== null ? [a.answerRef] : [],
      );
      const refRows = new Map((await loadRefRows(tx, userId, refs)).map((r) => [r.ref, r]));
      const fileRows = new Map((await loadFileRows(tx, userId, refs)).map((f) => [f.ref, f]));
      const rows = toRows(answers, draft.fieldLabels, refRows, fileRows);
      return {
        applicationId,
        title: target.title,
        company: target.company,
        postingUrl: httpUrl(target.url),
        rows,
      };
    },

    async field(userId, applicationId, fieldId) {
      // Counted before the key is fetched: a refused reveal touches neither KMS nor the row.
      await opts.reveals.take(userId);
      const key = await opts.keys.get(userId);
      const value = await opts.db.withUserTx(userId, async (t) => {
        const tx = db(t);
        await manualTarget(tx, applicationId);
        const row = (await listReviewAnswers(tx, applicationId)).find((a) => a.id === fieldId);
        if (row === undefined || needsYou(row)) return null;
        const ref =
          row.answerRef === null ? undefined : (await loadRefRows(tx, userId, [row.answerRef]))[0];
        const hidden =
          isSensitive(row) || (ref !== undefined && (ref.enc !== null || ref.sensitivity === 'S3'));
        // Plain rows are already on the sheet; this route reads only what the sheet hides.
        if (!hidden) return null;
        const plain = row.value ?? ref?.value ?? null;
        if (ref?.enc == null && plain === null) return null;
        // Audited in the transaction that reads it; a failed audit write aborts the read.
        await writeAudit(tx, {
          userId,
          actor: `user:${userId}`,
          action: 'answers.s3.view',
          target: { type: 'answer', id: ref?.enc?.rowId ?? row.id },
        });
        if (ref?.enc != null) {
          const v = decryptField<string | string[]>(
            key,
            { userId, table: 'answers', column: 'enc_value', rowId: ref.enc.rowId },
            ref.enc.ciphertext,
          );
          return Array.isArray(v) ? v.join(', ') : v;
        }
        return plain;
      });
      if (value === null) throw new AppError('not_found', 'Not found');
      return value;
    },
  };
}
