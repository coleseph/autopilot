/**
 * What an application's prepared answer shows its owner, shared by the review screen (T-708) and
 * the copy sheet (T-732). A stored answer keeps only a reference (`answer:`, `account:`,
 * `override:`, `file:`), so the reference is resolved here. S3 stays hidden: a sensitive row, or a
 * reference that points at ciphertext or an S3 row, never yields a value.
 */
import { selfIdQuestion } from '@autopilot/core';
import {
  loadFileRows,
  loadRefRows,
  type FileRow,
  type RefRow,
  type ReviewAnswerRow,
  type Tx,
} from '@autopilot/db';

export type ResolvedAnswer =
  | { readonly kind: 'hidden' }
  | { readonly kind: 'needs_you' }
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'file'; readonly name: string };

export const isSensitive = (r: ReviewAnswerRow): boolean =>
  r.sensitive || (r.intentKey !== null && selfIdQuestion(r.intentKey) !== undefined);

export const needsYou = (r: ReviewAnswerRow): boolean =>
  r.status !== 'ready' || r.decision === 'needs_you';

function resolve(
  a: ReviewAnswerRow,
  refRows: ReadonlyMap<string, RefRow>,
  fileRows: ReadonlyMap<string, FileRow>,
): ResolvedAnswer {
  if (isSensitive(a)) return { kind: 'hidden' };
  if (needsYou(a)) return { kind: 'needs_you' };
  if (a.value !== null) return { kind: 'text', value: a.value };
  const file = a.answerRef === null ? undefined : fileRows.get(a.answerRef);
  if (file !== undefined) return { kind: 'file', name: file.name };
  const ref = a.answerRef === null ? undefined : refRows.get(a.answerRef);
  // A reference that resolves to ciphertext or an S3 row stays hidden, whatever its intent says.
  if (ref !== undefined && (ref.enc !== null || ref.sensitivity === 'S3'))
    return { kind: 'hidden' };
  if (ref?.value != null) return { kind: 'text', value: ref.value };
  return { kind: 'needs_you' };
}

/** Each row with what may be shown for it, in the order given. */
export async function resolveAnswers(
  tx: Tx,
  userId: string,
  answers: readonly ReviewAnswerRow[],
): Promise<readonly { readonly row: ReviewAnswerRow; readonly shown: ResolvedAnswer }[]> {
  const refs = answers.flatMap((a) =>
    !isSensitive(a) && !needsYou(a) && a.value === null && a.answerRef !== null
      ? [a.answerRef]
      : [],
  );
  const refRows = new Map((await loadRefRows(tx, userId, refs)).map((r) => [r.ref, r]));
  const fileRows = new Map((await loadFileRows(tx, userId, refs)).map((f) => [f.ref, f]));
  return answers.map((row) => ({ row, shown: resolve(row, refRows, fileRows) }));
}
