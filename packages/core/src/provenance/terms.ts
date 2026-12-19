/**
 * Posting terms for tailoring (T-401). Deterministic: the words a tailored resume may echo from the
 * posting come from its validated requirements (T-306), never from the model. Each term is a tool,
 * skill or credential name short enough to match as a phrase.
 */
import { trimEnd } from './text.js';

export interface RequirementLike {
  readonly text: string;
  readonly kind: string;
}

export const MAX_POSTING_TERMS = 30;
const TERM_KINDS = new Set(['skill', 'certification', 'language']);
const MAX_TERM_WORDS = 4;
const MAX_TERM_CHARS = 40;

/** Lead-ins that wrap a skill in a sentence ("Experience with Kubernetes"). */
const LEAD_INS = [
  'experience with',
  'experience in',
  'experience using',
  'proficiency in',
  'proficiency with',
  'proficient in',
  'proficient with',
  'knowledge of',
  'familiarity with',
  'expertise in',
  'strong',
  'solid',
  'hands-on',
];

/** Name-shaped tokens: capitalised, acronyms, or with tech punctuation (C++, C#, Node.js, CI/CD). */
const NAME_TOKEN = /^(?:\p{Lu}[\p{L}\p{N}]*|[\p{L}\p{N}]+(?:[+#]+|[./][\p{L}\p{N}]+)+)$/u;

function clean(s: string): string {
  return s.normalize('NFKC').replace(/\s+/gu, ' ').trim();
}

function stripLeadIn(s: string): string {
  const lower = s.toLowerCase();
  for (const l of LEAD_INS) if (lower.startsWith(`${l} `)) return s.slice(l.length + 1).trim();
  return s;
}

/** Tokens split on separators that never sit inside a tool name. */
function tokens(s: string): string[] {
  return s
    .split(/[\s,;:()]+/u)
    .map((t) => trimEnd(t, (c) => c === '.' || c === '!' || c === '?'))
    .filter((t) => t !== '');
}

/**
 * Terms from requirement texts of kind skill, certification or language: the whole text when it is
 * already short (after a lead-in), otherwise the name-shaped tokens inside it. Order follows the
 * requirements; duplicates (case-insensitive) are dropped; at most MAX_POSTING_TERMS.
 */
export function postingTermsFrom(requirements: readonly RequirementLike[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (t: string): void => {
    const term = trimEnd(clean(t), (c) => c === '.' || c === ',' || c === ';' || c === ':');
    const key = term.toLowerCase();
    if (term === '' || term.length > MAX_TERM_CHARS || seen.has(key)) return;
    seen.add(key);
    out.push(term);
  };
  for (const r of requirements) {
    if (!TERM_KINDS.has(r.kind)) continue;
    const text = stripLeadIn(clean(r.text));
    const words = tokens(text);
    if (words.length > 0 && words.length <= MAX_TERM_WORDS && text.length <= MAX_TERM_CHARS) {
      add(text);
    } else {
      // The first word of a sentence is capitalised for grammar, not because it is a name.
      words
        .slice(1)
        .filter((w) => NAME_TOKEN.test(w))
        .forEach(add);
    }
    if (out.length >= MAX_POSTING_TERMS) break;
  }
  return out.slice(0, MAX_POSTING_TERMS);
}
