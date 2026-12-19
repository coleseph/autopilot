/**
 * Lexicon stage (doc 04 section 7 step 2). Each intent's phrase patterns run against normalized
 * text; an intent's `unless` patterns veto its own hit; `overrides` lets a combined-question
 * intent win over the intents it names. More than one intent left standing is ambiguous and
 * returns no match, and so does a compound question ("... and do you ..."), so a question that
 * asks two things goes to needs-you rather than guessing.
 */
import type { IntentDef } from './types.js';

export const LEXICON_CONFIDENCE = 0.99;

/**
 * "... and do you need relocation support?": a second question joined to the first. Only one of
 * its intents may be in the lexicon, so a single hit is not evidence of a single question.
 */
const COMPOUND = /\b(and|or|also) (do|does|will|would|are|is|have|has|can|could|did) you\b/;

interface CompiledIntent {
  readonly key: string;
  readonly phrases: readonly RegExp[];
  readonly unless: readonly RegExp[];
  readonly overrides: ReadonlySet<string>;
}

export type LexiconResult =
  | { readonly kind: 'hit'; readonly intent: string }
  | { readonly kind: 'ambiguous'; readonly intents: readonly string[] }
  | { readonly kind: 'miss' };

export interface Lexicon {
  match(normalized: string): LexiconResult;
}

function compile(def: IntentDef): CompiledIntent {
  return {
    key: def.key,
    phrases: def.lexicon.phrases.map((p) => new RegExp(p)),
    unless: (def.lexicon.unless ?? []).map((p) => new RegExp(p)),
    overrides: new Set(def.lexicon.overrides ?? []),
  };
}

export function createLexicon(taxonomy: readonly IntentDef[]): Lexicon {
  const keys = new Set(taxonomy.map((d) => d.key));
  for (const def of taxonomy) {
    for (const o of def.lexicon.overrides ?? []) {
      if (!keys.has(o)) throw new Error(`intent ${def.key} overrides unknown intent ${o}`);
    }
  }
  const compiled = taxonomy.map(compile);
  return {
    match(normalized) {
      const compound = COMPOUND.test(normalized);
      const hits = compiled.filter(
        (c) =>
          c.phrases.some((r) => r.test(normalized)) && !c.unless.some((r) => r.test(normalized)),
      );
      const overridden = new Set(hits.flatMap((h) => [...h.overrides]));
      const left = hits.filter((h) => !overridden.has(h.key)).map((h) => h.key);
      if (left.length === 1 && left[0] !== undefined && !compound) {
        return { kind: 'hit', intent: left[0] };
      }
      if (left.length === 0 && hits.length === 0) return { kind: 'miss' };
      return { kind: 'ambiguous', intents: hits.map((h) => h.key) };
    },
  };
}
