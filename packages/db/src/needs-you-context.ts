/**
 * Reading a needs-you item's stored context (T-410): the form's options, and T-956's question key
 * input (intents askedFieldOf), which is S1 and never an answer.
 */
type ItemContext = { readonly options?: unknown; readonly askedField?: unknown } | null;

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
