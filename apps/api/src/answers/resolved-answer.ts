/**
 * What an application's prepared answer shows its owner, shared by the review screen (T-708) and
 * the copy sheet (T-732). A stored answer keeps only a reference (`answer:`, `account:`,
 * `override:`, `file:`), so the reference is resolved here. S3 stays hidden: a sensitive row, or a
 * reference that points at ciphertext or an S3 row, never yields a value. The one sealed value that
 * is shown is the person's own address for employers' replies (T-1014, S2): they must see which
 * address goes on the form.
 */
import { selfIdQuestion } from '@autopilot/core';
import type { UserKey } from '@autopilot/crypto';
import {
  decryptField,
  loadFileRows,
  loadRefRows,
  type FileRow,
  type RefRow,
  type ReviewAnswerRow,
  type Tx,
} from '@autopilot/db';

import type { KeyProvider } from './types';

export type ResolvedAnswer =
  | { readonly kind: 'hidden' }
  | { readonly kind: 'needs_you' }
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'file'; readonly name: string };

export const isSensitive = (r: ReviewAnswerRow): boolean =>
  r.sensitive || (r.intentKey !== null && selfIdQuestion(r.intentKey) !== undefined);

export const needsYou = (r: ReviewAnswerRow): boolean =>
  r.status !== 'ready' || r.decision === 'needs_you';

/** Opens the addresses while answers are resolved, or notes that a key is needed for one. */
export interface AddressOpener {
  readonly key: UserKey | null;
  missed: boolean;
}

/**
 * Runs `read` in the owner's transaction, and once more with their key when it met a sealed
 * address. So the key service is asked between two transactions, and only for the people who use one.
 */
export async function openingAddresses<T>(
  deps: {
    readonly db: {
      withUserTx<R>(userId: string, fn: (tx: object) => Promise<R>): Promise<R>;
    };
    readonly keys: KeyProvider;
  },
  userId: string,
  read: (tx: Tx, opener: AddressOpener) => Promise<T>,
): Promise<T> {
  const first: AddressOpener = { key: null, missed: false };
  const out = await deps.db.withUserTx(userId, (tx) => read(tx as Tx, first));
  if (!first.missed) return out;
  const key = await deps.keys.get(userId);
  return deps.db.withUserTx(userId, (tx) => read(tx as Tx, { key, missed: false }));
}

function resolve(
  a: ReviewAnswerRow,
  refRows: ReadonlyMap<string, RefRow>,
  fileRows: ReadonlyMap<string, FileRow>,
  opener: AddressOpener | undefined,
): ResolvedAnswer {
  if (isSensitive(a)) return { kind: 'hidden' };
  if (needsYou(a)) return { kind: 'needs_you' };
  if (a.value !== null) return { kind: 'text', value: a.value };
  const file = a.answerRef === null ? undefined : fileRows.get(a.answerRef);
  if (file !== undefined) return { kind: 'file', name: file.name };
  const ref = a.answerRef === null ? undefined : refRows.get(a.answerRef);
  if (ref?.enc?.at.table === 'mail_addresses' && opener !== undefined) {
    if (opener.key !== null)
      return {
        kind: 'text',
        value: decryptField<string>(opener.key, ref.enc.at, ref.enc.ciphertext),
      };
    opener.missed = true;
  }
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
  opener?: AddressOpener,
): Promise<readonly { readonly row: ReviewAnswerRow; readonly shown: ResolvedAnswer }[]> {
  const refs = answers.flatMap((a) =>
    !isSensitive(a) && !needsYou(a) && a.value === null && a.answerRef !== null
      ? [a.answerRef]
      : [],
  );
  const refRows = new Map((await loadRefRows(tx, userId, refs)).map((r) => [r.ref, r]));
  const fileRows = new Map((await loadFileRows(tx, userId, refs)).map((f) => [f.ref, f]));
  return answers.map((row) => ({ row, shown: resolve(row, refRows, fileRows, opener) }));
}
