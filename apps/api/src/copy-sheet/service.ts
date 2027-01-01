/**
 * The Manual-lane copy sheet (T-732 §3, §4).
 *
 * - The sheet is served in `manual_prep`, and for an application whose automatic attempt was handed
 *   back to the person and that waits in review (T-759 AC 4: the runner stopped at a visible check,
 *   an emailed code or a login, or its route is closed; the person sends it in their own browser
 *   with the link and the prepared answers). It never carries an S3 value: sensitive rows (S3 by
 *   the intent catalog, an intent the catalog does not know, or a self-ID question) come back as
 *   `hidden` with their label only.
 * - `field` returns one hidden row's value. It draws on the hourly reveal budget shared with
 *   `selfId.get` before the user's key is fetched, and audits `answers.s3.view` in the transaction
 *   that decrypts; a failed audit write aborts the read. The value goes only into the response.
 * - Nothing here calls a model: this module may not import `@autopilot/llm-gateway` (boundaries).
 */
import { AppError, type CopySheetView } from '@autopilot/contracts';
import {
  decryptField,
  listReviewAnswers,
  loadApplicationDraft,
  loadCopySheetTarget,
  loadRefRows,
  type ReviewAnswerRow,
  type Tx,
} from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import {
  isSensitive,
  needsYou,
  resolveAnswers,
  type ResolvedAnswer,
} from '../answers/resolved-answer';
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
  /** The sheet; 404 when the application has no draft yet, 409 when it is not the person's to send. */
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

function httpUrl(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

function toRow(
  a: ReviewAnswerRow,
  shown: ResolvedAnswer,
  labels: Readonly<Record<string, string>>,
): Row {
  const base = { fieldId: a.id, label: labels[a.fieldSignature] ?? 'Question' };
  return shown.kind === 'hidden'
    ? { ...shown, ...base, intentKey: a.intentKey }
    : { ...shown, ...base };
}

/** States in which an application handed back by the runner waits for the person (One-tap review). */
const HANDED_BACK_STATES: ReadonlySet<string> = new Set(['awaiting_review', 'approved']);

function sentByThePerson(target: { state: string; handedBack: boolean }): boolean {
  if (target.state === 'manual_prep') return true;
  return target.handedBack && HANDED_BACK_STATES.has(target.state);
}

async function manualTarget(tx: Tx, applicationId: string) {
  const target = await loadCopySheetTarget(tx, applicationId);
  if (target === null) throw new AppError('not_found', 'Not found');
  if (!sentByThePerson(target)) throw notManual(target.state);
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
      const rows = (await resolveAnswers(tx, userId, answers)).map((r) =>
        toRow(r.row, r.shown, draft.fieldLabels),
      );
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
