import { AppError, type AnswerItem } from '@autopilot/contracts';
import {
  checkSelfIdChoices,
  missingRequired,
  SELF_ID_QUESTIONS,
  selfIdQuestion,
} from '@autopilot/core';
import { uuidv7 } from '@autopilot/crypto';
import {
  answers,
  decryptField,
  encryptField,
  questionIntents,
  type Encrypted,
  type Tx,
} from '@autopilot/db';
import { writeAudit, type Logger } from '@autopilot/observability';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Database, UserTx } from '../deps';
import type { RevealBudget } from './reveal-budget';
import type { AnswersService, KeyProvider } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

const bad = (path: string, code: string, message: string): AppError =>
  new AppError('invalid_request', message, [{ path, code }]);

export interface IntentRow {
  id: string;
  key: string;
  label: string;
  answerType: string | null;
  sensitivity: string | null;
}

/** The latest taxonomy version of an intent. Unknown keys are a 404, never a guess. */
async function intentByKey(tx: Tx, key: string): Promise<IntentRow> {
  const [row] = await tx
    .select({
      id: questionIntents.id,
      key: questionIntents.key,
      label: questionIntents.label,
      answerType: questionIntents.answerType,
      sensitivity: questionIntents.sensitivity,
    })
    .from(questionIntents)
    .where(eq(questionIntents.key, key))
    .orderBy(sql`${questionIntents.version} desc nulls last`)
    .limit(1);
  if (!row) throw new AppError('not_found', 'Not found');
  return row;
}

const REF = (userId: string, rowId: string) =>
  ({ userId, table: 'answers', column: 'enc_value', rowId }) as const;

function toItem(row: typeof answers.$inferSelect, intent: IntentRow): AnswerItem {
  return {
    intentKey: intent.key,
    label: intent.label,
    answerType: intent.answerType ?? 'text',
    value: row.value ?? '',
    source: row.source as AnswerItem['source'],
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
  };
}

export function validateStandard(intent: IntentRow, value: string): void {
  if (intent.answerType === 'yes_no' && value !== 'yes' && value !== 'no') {
    throw bad('value', 'invalid_yes_no', 'Answer must be yes or no');
  }
  if (intent.answerType === 'number' && !Number.isFinite(Number(value))) {
    throw bad('value', 'invalid_number', 'Answer must be a number');
  }
}

export interface AnswersServiceOptions {
  readonly db: Database;
  readonly keys: KeyProvider;
  /** The S3 reveal budget shared with the copy sheet (T-732); required, there is no unlimited default. */
  readonly reveals: RevealBudget;
  readonly logger?: Logger;
}

export function createAnswersService(opts: AnswersServiceOptions): AnswersService {
  const audit = (
    tx: Tx,
    userId: string,
    action: 'answers.s3.view' | 'self_id.update',
    answerId: string,
  ) =>
    writeAudit(
      tx,
      {
        userId,
        actor: `user:${userId}`,
        action,
        target: { type: 'answer', id: answerId },
      },
      opts.logger,
    );

  async function answeredSelfIdKeys(tx: Tx): Promise<Set<string>> {
    const rows = await tx
      .select({ key: questionIntents.key })
      .from(answers)
      .innerJoin(questionIntents, eq(answers.intentId, questionIntents.id))
      .where(
        and(
          inArray(
            questionIntents.key,
            SELF_ID_QUESTIONS.map((q) => q.intentKey),
          ),
          sql`${answers.encValue} is not null`,
        ),
      );
    return new Set(rows.map((r) => r.key));
  }

  return {
    async list(txh, _userId, page) {
      const rows = await db(txh)
        .select({ a: answers, i: questionIntents })
        .from(answers)
        .innerJoin(questionIntents, eq(answers.intentId, questionIntents.id))
        // S3 never leaves through a list: filter on both the class and the column.
        .where(
          and(
            sql`${answers.encValue} is null`,
            sql`coalesce(${questionIntents.sensitivity}, 'S3') <> 'S3'`,
            sql`${answers.value} is not null`,
          ),
        )
        .orderBy(questionIntents.label, questionIntents.id)
        .limit(page.limit + 1)
        .offset(page.offset);
      return rows.map((r) =>
        toItem(r.a, {
          id: r.i.id,
          key: r.i.key,
          label: r.i.label,
          answerType: r.i.answerType,
          sensitivity: r.i.sensitivity,
        }),
      );
    },

    async put(txh, userId, intentKey, value) {
      const tx = db(txh);
      const intent = await intentByKey(tx, intentKey);
      if (intent.sensitivity === 'S3' || selfIdQuestion(intentKey)) {
        throw bad('intentKey', 'use_self_id', 'Sensitive answers are set on the self-ID screen');
      }
      validateStandard(intent, value);
      const now = new Date();
      const [row] = await tx
        .insert(answers)
        .values({ userId, intentId: intent.id, value, source: 'user', confirmedAt: now })
        .onConflictDoUpdate({
          target: [answers.userId, answers.intentId],
          set: { value, encValue: null, source: 'user', confirmedAt: now, updatedAt: now },
        })
        .returning();
      if (!row) throw new AppError('internal', 'Answer was not stored');
      return toItem(row, intent);
    },

    async selfIdStatus(txh) {
      const answered = await answeredSelfIdKeys(db(txh));
      return {
        questions: SELF_ID_QUESTIONS.map((q) => ({
          intentKey: q.intentKey,
          label: q.label,
          explanation: q.explanation,
          multi: q.multi,
          required: q.required,
          options: q.options.map((o) => ({ id: o.id, label: o.label })),
          answered: answered.has(q.intentKey),
        })),
        complete: missingRequired(answered).length === 0,
      };
    },

    async selfIdComplete(txh) {
      return missingRequired(await answeredSelfIdKeys(db(txh))).length === 0;
    },

    async selfIdGet(userId, intentKey) {
      if (!selfIdQuestion(intentKey)) throw new AppError('not_found', 'Not found');
      // Counted before the key is fetched: a refused reveal touches neither KMS nor the row.
      await opts.reveals.take(userId);
      const key = await opts.keys.get(userId);
      return opts.db.withUserTx(userId, async (txh) => {
        const tx = db(txh);
        const intent = await intentByKey(tx, intentKey);
        const [row] = await tx
          .select()
          .from(answers)
          .where(and(eq(answers.userId, userId), eq(answers.intentId, intent.id)));
        if (!row?.encValue) throw new AppError('not_found', 'Not found');
        // The view is audited in the same transaction that reads it; a failed audit write aborts the read.
        await audit(tx, userId, 'answers.s3.view', row.id);
        return decryptField<string[]>(key, REF(userId, row.id), row.encValue);
      });
    },

    async selfIdPut(userId, intentKey, choices) {
      const check = checkSelfIdChoices(intentKey, choices);
      if (!check.ok) {
        if (check.code === 'unknown_question') throw new AppError('not_found', 'Not found');
        throw bad('choices', check.code, 'Choose from the listed options');
      }
      const key = await opts.keys.get(userId);
      await opts.db.withUserTx(userId, async (txh) => {
        const tx = db(txh);
        const intent = await intentByKey(tx, intentKey);
        const now = new Date();
        // The ciphertext is bound to the row id it ends up in. Insert first (DO NOTHING); if a
        // concurrent request won the unique (user, intent) race, re-encrypt for the winner's id.
        const candidate = uuidv7();
        const [inserted] = await tx
          .insert(answers)
          .values({
            id: candidate,
            userId,
            intentId: intent.id,
            value: null,
            encValue: encryptField(key, REF(userId, candidate), check.choices),
            source: 'user',
            confirmedAt: now,
          })
          .onConflictDoNothing({ target: [answers.userId, answers.intentId] })
          .returning({ id: answers.id });
        let id = inserted?.id;
        if (id === undefined) {
          const [existing] = await tx
            .select({ id: answers.id })
            .from(answers)
            .where(and(eq(answers.userId, userId), eq(answers.intentId, intent.id)))
            .for('update');
          if (!existing) throw new AppError('internal', 'Answer row vanished');
          id = existing.id;
          const enc: Encrypted<string[]> = encryptField(key, REF(userId, id), check.choices);
          await tx
            .update(answers)
            .set({ value: null, encValue: enc, source: 'user', confirmedAt: now, updatedAt: now })
            .where(eq(answers.id, id));
        }
        await audit(tx, userId, 'self_id.update', id);
      });
    },
  };
}
