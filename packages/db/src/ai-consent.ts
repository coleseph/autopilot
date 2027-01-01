/**
 * AI consent storage (T-924, docs/design/T-924.md sections 3 and 7). One answer per user lives on
 * the users row; the history is the ai_consent.* audit rows the API writes next to each change.
 *
 * Every function runs in the caller's user transaction, so a change and its audit row commit
 * together. Nothing here knows the current disclosure version: callers pass it, so the one number
 * stays in packages/contracts (ai-consent.generated.ts).
 */
import { eq, sql } from 'drizzle-orm';
import { experienceFacts, experienceNotes, users } from './schema/index.js';
import type { Tx } from './tx.js';

export type AiConsentAnswer = 'granted' | 'declined';

export interface AiConsentRecord {
  /** Null means the user was never asked. */
  readonly answer: AiConsentAnswer | null;
  readonly version: number | null;
  readonly at: Date | null;
}

export const NO_AI_CONSENT: AiConsentRecord = { answer: null, version: null, at: null };

/** True only for a grant recorded at `currentVersion` or later. A decline, or no answer, is false. */
export function aiConsentAllows(record: AiConsentRecord, currentVersion: number): boolean {
  return record.answer === 'granted' && record.version !== null && record.version >= currentVersion;
}

/** The user's recorded answer. A missing row (a deleted user) reads as never asked. */
export async function readAiConsent(
  tx: Tx,
  userId: string,
  /** `FOR SHARE` on the user's row: a withdrawal (an update of that row) waits for this transaction. */
  lockShare = false,
): Promise<AiConsentRecord> {
  const q = tx
    .select({ a: users.aiConsent, v: users.aiConsentVersion, at: users.aiConsentAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const [row] = await (lockShare ? q.for('share') : q);
  if (row === undefined || row.a === null) return NO_AI_CONSENT;
  return { answer: row.a as AiConsentAnswer, version: row.v, at: row.at };
}

/** Records the answer. Returns false when the user row is not visible (nothing was written). */
export async function writeAiConsent(
  tx: Tx,
  userId: string,
  answer: AiConsentAnswer,
  version: number,
  at: Date = new Date(),
): Promise<boolean> {
  const rows = await tx
    .update(users)
    .set({ aiConsent: answer, aiConsentVersion: version, aiConsentAt: at })
    .where(eq(users.id, userId))
    .returning({ id: users.id });
  return rows.length === 1;
}

/**
 * Withdrawal (design section 7): the answer becomes `declined` at the current version, and the
 * stored profile embeddings are deleted so matching is the same as for someone who never granted.
 * A later grant rebuilds them on the next profile refresh. The open experience note (T-741 D2: the
 * words a model was to read) goes too, in the same transaction. Returns how many embeddings were removed.
 */
export async function withdrawAiConsent(
  tx: Tx,
  userId: string,
  version: number,
  at: Date = new Date(),
): Promise<{ written: boolean; embeddingsDeleted: number }> {
  const written = await writeAiConsent(tx, userId, 'declined', version, at);
  if (!written) return { written, embeddingsDeleted: 0 };
  await tx.delete(experienceNotes).where(eq(experienceNotes.userId, userId));
  const cleared = await tx
    .update(experienceFacts)
    .set({ embedding: null })
    .where(sql`${experienceFacts.userId} = ${userId} AND ${experienceFacts.embedding} IS NOT NULL`)
    .returning({ id: experienceFacts.id });
  return { written, embeddingsDeleted: cleared.length };
}
