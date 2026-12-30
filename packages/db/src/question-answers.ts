/**
 * T-956 ask once (docs/design/T-956.md section 5): the rows behind "we remember it".
 *
 * Raw reads and writes only. Every write goes through packages/intents (question-answer-store.ts),
 * which first checks that the question may be saved at all (never a risky or S3-looking one) and
 * where a saved answer may be used again (build condition 7); a test keeps other callers out.
 * `value` is S2: these functions never log it, and no audit event carries it.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { fieldMappingConfirmations, questionAnswers } from './schema/index.js';
import type { Tx } from './tx.js';

export type QuestionAnswerFamilyRow = 'text' | 'long_text' | 'single' | 'multi' | 'boolean';

export interface QuestionAnswerRow {
  readonly questionKey: string;
  readonly family: QuestionAnswerFamilyRow;
  readonly value: string;
  readonly companyId: string;
  readonly reuseEverywhere: boolean;
  readonly confirmedAt: Date;
}

/** One answer per (user, question key, employer); a later answer for the same employer replaces it. */
export async function upsertQuestionAnswerRow(
  tx: Tx,
  userId: string,
  row: QuestionAnswerRow,
): Promise<void> {
  await tx
    .insert(questionAnswers)
    .values({ userId, ...row })
    .onConflictDoUpdate({
      target: [questionAnswers.userId, questionAnswers.questionKey, questionAnswers.companyId],
      set: {
        family: row.family,
        value: row.value,
        reuseEverywhere: row.reuseEverywhere,
        confirmedAt: row.confirmedAt,
      },
    });
}

/** The user's saved answers for these question keys, newest first. RLS scopes them to the user. */
export async function questionAnswerRows(
  tx: Tx,
  questionKeys: readonly string[],
): Promise<QuestionAnswerRow[]> {
  if (questionKeys.length === 0) return [];
  const rows = await tx
    .select({
      questionKey: questionAnswers.questionKey,
      family: questionAnswers.family,
      value: questionAnswers.value,
      companyId: questionAnswers.companyId,
      reuseEverywhere: questionAnswers.reuseEverywhere,
      confirmedAt: questionAnswers.confirmedAt,
    })
    .from(questionAnswers)
    .where(inArray(questionAnswers.questionKey, [...questionKeys]))
    .orderBy(sql`${questionAnswers.confirmedAt} desc, ${questionAnswers.id} desc`);
  return rows.map((r) => ({ ...r, family: r.family as QuestionAnswerFamilyRow }));
}

export async function deleteQuestionAnswerRow(
  tx: Tx,
  questionKey: string,
  companyId: string,
): Promise<boolean> {
  const res = await tx
    .delete(questionAnswers)
    .where(
      and(eq(questionAnswers.questionKey, questionKey), eq(questionAnswers.companyId, companyId)),
    )
    .returning({ id: questionAnswers.id });
  return res.length > 0;
}

export interface MappingConfirmationRow {
  readonly questionKey: string;
  readonly intentKey: string;
  readonly confirmedAt: Date;
}

/** The person confirmed which intent this question asks; a later confirmation replaces it. */
export async function upsertMappingConfirmationRow(
  tx: Tx,
  userId: string,
  row: MappingConfirmationRow,
): Promise<void> {
  await tx
    .insert(fieldMappingConfirmations)
    .values({ userId, ...row })
    .onConflictDoUpdate({
      target: [fieldMappingConfirmations.userId, fieldMappingConfirmations.questionKey],
      set: { intentKey: row.intentKey, confirmedAt: row.confirmedAt },
    });
}

export async function mappingConfirmationRows(
  tx: Tx,
  questionKeys: readonly string[],
): Promise<MappingConfirmationRow[]> {
  if (questionKeys.length === 0) return [];
  return tx
    .select({
      questionKey: fieldMappingConfirmations.questionKey,
      intentKey: fieldMappingConfirmations.intentKey,
      confirmedAt: fieldMappingConfirmations.confirmedAt,
    })
    .from(fieldMappingConfirmations)
    .where(inArray(fieldMappingConfirmations.questionKey, [...questionKeys]));
}

/**
 * Whether any saved answer is tied to this company (T-894: a company is removed only when none is,
 * because the foreign key cascades). Row security applies, so the worker sees none of other
 * people's rows; the caller keeps that in mind.
 */
export async function companyHasAnswers(tx: Tx, companyId: string): Promise<boolean> {
  const r = await tx
    .select({ id: questionAnswers.id })
    .from(questionAnswers)
    .where(eq(questionAnswers.companyId, companyId))
    .limit(1);
  return r.length > 0;
}
