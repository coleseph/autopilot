import type { IntentDef } from '../types.js';

type Defaults = Pick<IntentDef, 'risk' | 'sensitivity' | 'rule' | 'reuse'>;

/** Builds a group of intents that share risk, sensitivity, rule and reuse. */
export function group(
  defaults: Defaults,
  defs: readonly (Omit<IntentDef, keyof Defaults> & Partial<Defaults>)[],
): IntentDef[] {
  return defs.map((d) => ({ ...defaults, ...d }));
}
