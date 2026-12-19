/**
 * View model for the voluntary self-ID screen (T-206). Pure and framework-free so the rules are
 * tested without a browser: nothing is pre-selected, declining stands alone, and Continue stays
 * disabled until every required question has an explicit choice (declining counts).
 */
import { DECLINE } from '@autopilot/core';

export interface SelfIdQuestionStatus {
  readonly intentKey: string;
  readonly label: string;
  readonly explanation: string;
  readonly multi: boolean;
  readonly required: boolean;
  readonly options: readonly { id: string; label: string }[];
  readonly answered: boolean;
}

export type Selections = Readonly<Record<string, readonly string[]>>;

/** A fresh screen has no selections, whatever was stored: the server never sends a stored choice. */
export function initialSelections(): Selections {
  return {};
}

export function toggleChoice(
  q: SelfIdQuestionStatus,
  current: Selections,
  optionId: string,
): Selections {
  if (!q.options.some((o) => o.id === optionId)) return current;
  const had = current[q.intentKey] ?? [];
  let next: string[];
  if (optionId === DECLINE) {
    next = had.includes(DECLINE) ? [] : [DECLINE];
  } else if (q.multi) {
    const without = had.filter((x) => x !== DECLINE);
    next = without.includes(optionId)
      ? without.filter((x) => x !== optionId)
      : [...without, optionId];
  } else {
    next = had.includes(optionId) ? [] : [optionId];
  }
  return { ...current, [q.intentKey]: next };
}

/** Questions that still block Continue. A question already answered on the server does not block. */
export function blockingQuestions(
  questions: readonly SelfIdQuestionStatus[],
  selections: Selections,
): string[] {
  return questions
    .filter((q) => q.required && !q.answered && (selections[q.intentKey] ?? []).length === 0)
    .map((q) => q.intentKey);
}

export function canContinue(
  questions: readonly SelfIdQuestionStatus[],
  selections: Selections,
): boolean {
  return blockingQuestions(questions, selections).length === 0;
}

/** What to send: only questions the user touched this session. */
export function pendingSubmissions(
  selections: Selections,
): { intentKey: string; choices: string[] }[] {
  return Object.entries(selections)
    .filter(([, c]) => c.length > 0)
    .map(([intentKey, c]) => ({ intentKey, choices: [...c] }));
}
