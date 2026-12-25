/**
 * Wording and view models for the answers screens (T-722). Pure and shared with its tests.
 * Self-ID rules (T-206, ADR-0013): no stored choice is ever pre-selected or shown in a list, an
 * answered question shows only a mask, and a revealed choice is shown as the option labels the
 * user picked, never as raw ids or values.
 */
import type { AnswerItem, SelfIdQuestion } from './api.js';
import type { FailureReason } from '../outcome.js';

export const FAILURE_TEXT: Readonly<Record<FailureReason, string>> = {
  signed_out: 'Your session ended. Sign in again.',
  step_up_required: 'This needs a recent check that it is you.',
  enroll_factor: 'Set up an authenticator app first, then try again.',
  limit_reached: 'Too many changes just now. Try again in a minute.',
  invalid: 'That value was not accepted. Check it and try again.',
  not_found: 'That item was not found.',
  unavailable: 'Something went wrong on our side. Try again in a moment.',
};

export const NOTICE_TEXT: Readonly<Record<string, string>> = {
  answer_saved: 'Answer saved.',
  self_id_saved: 'Your choice was saved.',
  banned_saved: 'Banned phrases saved.',
  samples_saved: 'Writing samples analysed. The text itself was not kept.',
  samples_deleted: 'Writing style removed.',
};

export function failureText(reason: string): string {
  return Object.hasOwn(FAILURE_TEXT, reason)
    ? FAILURE_TEXT[reason as FailureReason]
    : FAILURE_TEXT.unavailable;
}

const SOURCE_LABEL: Readonly<Record<AnswerItem['source'], string>> = {
  user: 'You wrote this',
  pack: 'From the standard pack',
  composed: 'Composed from your facts',
};

export interface AnswerRow {
  readonly intentKey: string;
  readonly label: string;
  readonly value: string;
  /** Saved as `yes` or `no`, so the screen offers those two and nothing else. */
  readonly yesNo: boolean;
  readonly source: string;
  readonly confirmed: string;
}

/** Date only, UTC, so the text does not change between server and browser. */
export function dateLabel(iso: string): string {
  return iso.slice(0, 10);
}

export function answerRow(a: AnswerItem): AnswerRow {
  return {
    intentKey: a.intentKey,
    label: a.label,
    value: a.value,
    yesNo: a.answerType === 'yes_no',
    source: SOURCE_LABEL[a.source],
    confirmed:
      a.confirmedAt === null ? 'Not confirmed yet' : `Confirmed ${dateLabel(a.confirmedAt)}`,
  };
}

/** Answers grouped for the screen: ones the user confirmed first, then the rest, each by label. */
export function sortAnswers(items: readonly AnswerItem[]): AnswerItem[] {
  return [...items].sort((a, b) => {
    const ca = a.confirmedAt === null ? 1 : 0;
    const cb = b.confirmedAt === null ? 1 : 0;
    return ca - cb || a.label.localeCompare(b.label);
  });
}

/** The questions nearly every form asks, offered on the Answers screen until each has an answer. */
export interface StandardQuestion {
  readonly intentKey: string;
  readonly label: string;
  readonly type: 'text' | 'tel' | 'date' | 'yes_no';
  readonly hint?: string;
}

export const STANDARD_QUESTIONS: readonly StandardQuestion[] = [
  { intentKey: 'first_name', label: 'First name', type: 'text' },
  { intentKey: 'last_name', label: 'Last name', type: 'text' },
  { intentKey: 'phone', label: 'Phone number', type: 'tel' },
  {
    intentKey: 'current_location',
    label: 'Where you live now',
    type: 'text',
    hint: 'City and state.',
  },
  {
    intentKey: 'work_authorization',
    label: 'Are you legally authorized to work in the United States?',
    type: 'yes_no',
  },
  {
    intentKey: 'sponsorship_required',
    label: 'Will you now or in the future need visa sponsorship?',
    type: 'yes_no',
  },
  { intentKey: 'start_date', label: 'Earliest start date', type: 'date' },
];

/** The standard questions with no saved answer yet, in the order they are asked. */
export function unansweredStandard(items: readonly AnswerItem[]): StandardQuestion[] {
  const saved = new Set(items.map((a) => a.intentKey));
  return STANDARD_QUESTIONS.filter((q) => !saved.has(q.intentKey));
}

export const MASK = '••••••';

export interface SelfIdRow {
  readonly intentKey: string;
  readonly label: string;
  readonly explanation: string;
  readonly multi: boolean;
  readonly required: boolean;
  /** "Answered" with a mask, or "Not answered". Never a stored value. */
  readonly state: 'answered' | 'unanswered';
  readonly shown: string;
  readonly options: SelfIdQuestion['options'];
}

export function selfIdRow(q: SelfIdQuestion): SelfIdRow {
  return {
    intentKey: q.intentKey,
    label: q.label,
    explanation: q.explanation,
    multi: q.multi,
    required: q.required,
    state: q.answered ? 'answered' : 'unanswered',
    shown: q.answered ? MASK : 'Not answered',
    options: q.options,
  };
}

/** Option labels for revealed ids; an id the question no longer offers is dropped, never printed. */
/** A saved self-ID choice whose options were removed or renamed, so no label matches it any more. */
export const OPTIONS_CHANGED = 'options_changed';
export const OPTIONS_CHANGED_TEXT =
  'The options for this question changed. Choose your answer again on the Self-ID page.';
/** Shown before the tap: the choice is not read until the person asks for it. */
export const SELF_ID_HIDDEN_NOTE =
  'Your saved choice stays hidden until you tap Show. It clears from this page after two minutes.';

export function chosenLabels(q: SelfIdQuestion, ids: readonly string[]): string[] {
  const byId = new Map(q.options.map((o) => [o.id, o.label]));
  return ids.flatMap((id) => {
    const label = byId.get(id);
    return label === undefined ? [] : [label];
  });
}

/** Keeps only submitted ids the question offers, at most one for a single-choice question. */
export function validChoices(q: SelfIdQuestion, submitted: readonly string[]): string[] {
  const offered = new Set(q.options.map((o) => o.id));
  const ids = [...new Set(submitted)].filter((id) => offered.has(id));
  return q.multi ? ids.slice(0, 8) : ids.slice(0, 1);
}

const PHRASE_MAX = 200;
const PHRASES_MAX = 200;

/** One phrase per line: trimmed, de-duplicated (case-insensitive), empty lines dropped. */
export function parsePhrases(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const p = raw.trim().slice(0, PHRASE_MAX);
    const k = p.toLowerCase();
    if (p === '' || seen.has(k)) continue;
    seen.add(k);
    out.push(p);
    if (out.length === PHRASES_MAX) break;
  }
  return out;
}

/** Writing samples are separated by a line holding only `---`; each is 50 to 20,000 characters. */
export function parseSamples(text: string): { ok: true; samples: string[] } | { ok: false } {
  const parts = text
    .split(/^\s*---\s*$/m)
    .map((p) => p.trim())
    .filter((p) => p !== '');
  if (parts.length < 1 || parts.length > 5) return { ok: false };
  if (parts.some((p) => p.length < 50 || p.length > 20_000)) return { ok: false };
  return { ok: true, samples: parts };
}

export const FORMALITY_LABEL = { casual: 'Casual', neutral: 'Neutral', formal: 'Formal' } as const;
