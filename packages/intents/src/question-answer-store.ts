/**
 * T-956 ask once: the only writer of question_answers and field_mapping_confirmations.
 *
 * It computes the question key itself from the field (ats-core questionKey), so a caller cannot
 * pair a harmless label with another question's key. A save is refused unless
 * questionAnswerVerdict allows it; a lookup applies condition 7 (mayReuseAt). Values are S2: never
 * logged, never in an audit event, never in an error message.
 */
import {
  FIELD_FAMILIES,
  FORM_HOSTS,
  questionKey,
  type FieldFamily,
  type FormHost,
  type FormSchema,
} from '@autopilot/ats-core';
import { z } from 'zod';
import {
  allQuestionAnswerRows,
  mappingConfirmationRows,
  questionAnswerRows,
  upsertMappingConfirmationRow,
  upsertQuestionAnswerRow,
  type Tx,
} from '@autopilot/db';
import {
  mayReuseAt,
  questionAnswerVerdict,
  type QuestionAnswerFamily,
  type QuestionAnswerVerdict,
} from './question-answers.js';
import { intentByKey } from './taxonomy/index.js';

export interface AskedField {
  readonly family: FieldFamily;
  readonly label: string;
  readonly options: readonly string[];
  readonly systemName?: string;
  readonly ats?: FormHost;
}

/** The one builder of an AskedField from a form field: the reader and every writer use it. */
export function askedFieldOf(schema: FormSchema, field: FormSchema['fields'][number]): AskedField {
  return {
    ats: schema.ats,
    family: field.family,
    label: field.label,
    options: field.options.map((o) => o.label),
  };
}

/** An AskedField read back from storage (a needs-you item's context). */
export const AskedFieldSchema = z
  .object({
    ats: z.enum(FORM_HOSTS).optional(),
    family: z.enum(FIELD_FAMILIES),
    label: z.string().max(2000),
    options: z.array(z.string().max(500)).max(200),
  })
  .strict()
  .transform(({ ats, ...rest }): AskedField => (ats === undefined ? rest : { ...rest, ats }));

export function keyOf(field: AskedField): string {
  return questionKey(field);
}

export interface SaveAnswerInput {
  readonly userId: string;
  readonly field: AskedField;
  /** The intent the field is mapped to; a mapped field's answer belongs in `answers`. */
  readonly intentKey: string | null;
  readonly value: string;
  readonly companyId: string;
  readonly reuseEverywhere: boolean;
  readonly now: Date;
}

/** Saves the person's answer to a plain question, or says why it may not be saved. */
export async function saveQuestionAnswer(
  tx: Tx,
  input: SaveAnswerInput,
): Promise<QuestionAnswerVerdict> {
  const verdict = questionAnswerVerdict({
    label: input.field.label,
    family: input.field.family,
    intentKey: input.intentKey,
    value: input.value,
  });
  if (verdict.kind !== 'save') return verdict;
  await upsertQuestionAnswerRow(tx, input.userId, {
    questionKey: keyOf(input.field),
    family: input.field.family as QuestionAnswerFamily,
    value: input.value,
    companyId: input.companyId,
    reuseEverywhere: input.reuseEverywhere && input.field.family === 'long_text',
    confirmedAt: input.now,
  });
  return verdict;
}

/**
 * The saved answer to use for this field at this employer, or null (ask). A field that may not be
 * saved is never answered from a saved row either, so a row from before a rule tightened is unused.
 */
export async function savedAnswerFor(
  tx: Tx,
  field: AskedField,
  companyId: string,
): Promise<string | null> {
  const allowed = questionAnswerVerdict({
    label: field.label,
    family: field.family,
    intentKey: null,
    value: 'x',
  });
  if (allowed.kind !== 'save') return null;
  const rows = await questionAnswerRows(tx, [keyOf(field)]);
  const own = rows.find((r) => r.companyId === companyId);
  const pick = own ?? rows.find((r) => mayReuseAt(r, companyId));
  return pick?.value ?? null;
}

/** The question text a key holds (normalized, and shortened when long). */
function labelOfKey(key: string): string {
  return key.replace(/^q1:[a-z_]+:/u, '').replace(/:[^:]*$/u, '');
}

/**
 * T-754: every saved answer of the person that may be used at this employer, by question key. For a
 * form that cannot be read ahead of time: the browser gets the keys, computes the page's keys and
 * compares them there, so no question of the page leaves it. The rules are those of
 * `savedAnswerFor`: a question that may not be saved today is left out, an answer for this employer
 * wins, and another employer's answer is used only where condition 7 (`mayReuseAt`) allows. With no
 * employer known, only answers that may be used everywhere are returned.
 */
export async function savedAnswersUsableAt(
  tx: Tx,
  companyId: string | null,
): Promise<ReadonlyMap<string, string>> {
  const out = new Map<string, string>();
  const own = new Set<string>();
  for (const r of await allQuestionAnswerRows(tx)) {
    const verdict = questionAnswerVerdict({
      label: labelOfKey(r.questionKey),
      family: r.family,
      intentKey: null,
      value: 'x',
    });
    if (verdict.kind !== 'save') continue;
    const mine = companyId !== null && r.companyId === companyId;
    const usable = mine || (companyId !== null ? mayReuseAt(r, companyId) : mayReuseAt(r, ''));
    if (!usable || own.has(r.questionKey)) continue;
    // Rows come newest first: the first usable row stands, unless this employer has its own.
    if (mine) own.add(r.questionKey);
    if (mine || !out.has(r.questionKey)) out.set(r.questionKey, r.value);
  }
  return out;
}

/** Records which intent the person says this question asks. Unknown intents are refused. */
export async function confirmMapping(
  tx: Tx,
  userId: string,
  field: AskedField,
  intentKey: string,
  now: Date,
): Promise<boolean> {
  if (intentByKey(intentKey) === undefined) return false;
  await upsertMappingConfirmationRow(tx, userId, {
    questionKey: keyOf(field),
    intentKey,
    confirmedAt: now,
  });
  return true;
}

/** The intents this user confirmed for these fields, by question key. */
export async function confirmedMappings(
  tx: Tx,
  fields: readonly AskedField[],
): Promise<Map<string, string>> {
  const rows = await mappingConfirmationRows(tx, fields.map(keyOf));
  return new Map(
    rows
      .filter((r) => intentByKey(r.intentKey) !== undefined)
      .map((r) => [r.questionKey, r.intentKey]),
  );
}
