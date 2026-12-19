import { normalizeQuestion } from './normalize.js';
import type { Exemplar } from './similarity.js';
import type { IntentDef } from './types.js';

/** Normalized exemplars of a taxonomy, plus any promoted ones from the catalog. */
export function taxonomyExemplars(
  taxonomy: readonly IntentDef[],
  promoted: readonly Exemplar[] = [],
): Exemplar[] {
  const base = taxonomy.flatMap((d) =>
    d.exemplars.map((e) => ({ intent: d.key, text: normalizeQuestion(e) })),
  );
  return [...base, ...promoted];
}
