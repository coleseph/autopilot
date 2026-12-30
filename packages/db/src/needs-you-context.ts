/**
 * Reading a needs-you item's stored context (T-410): the form's options, and T-956's question key
 * input (intents askedFieldOf), which is S1 and never an answer, with the intents the person may
 * say the question asks.
 */
type ItemContext = {
  readonly options?: unknown;
  readonly askedField?: unknown;
  readonly mappingChoices?: unknown;
} | null;

const INTENT_KEY = /^[a-z][a-z0-9_.]{0,79}$/u;
export const MAX_MAPPING_CHOICES = 5;

/** T-956: the intent keys (S0) a plain question's item offers; anything malformed is dropped. */
export function mappingChoicesOf(context: ItemContext): string[] {
  const raw = context?.mappingChoices;
  if (!Array.isArray(raw) || context?.askedField === undefined) return [];
  return raw
    .filter((k): k is string => typeof k === 'string' && INTENT_KEY.test(k))
    .slice(0, MAX_MAPPING_CHOICES);
}

export function optionsOf(context: ItemContext): string[] {
  const raw = context?.options;
  return Array.isArray(raw) ? raw.filter((o): o is string => typeof o === 'string') : [];
}

/**
 * T-956: whether the person may choose "use for every employer": a field item for a plain question
 * (no intent, not asked per company) whose answer is typed text, so a saved long answer would
 * otherwise stay with this employer.
 */
export function offersReuseChoice(
  kind: string,
  reason: string | null,
  intentKey: string | null,
  context: ItemContext,
): boolean {
  if (kind !== 'field' || reason === 'per_company' || intentKey !== null) return false;
  const asked = context?.askedField;
  if (typeof asked !== 'object' || asked === null) return false;
  const family = (asked as { family?: unknown }).family;
  return family === 'text' || family === 'long_text';
}
