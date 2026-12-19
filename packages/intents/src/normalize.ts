/**
 * Question normalisation (doc 04 section 7 step 1): lowercase, fold accents, drop required
 * markers, remove the company name, strip punctuation and collapse whitespace. Output holds only
 * a-z, 0-9 and single spaces, which is what lexicon patterns and exemplar indexes assume.
 */
const MAX_INPUT = 2_000;

const REQUIRED_MARKERS = /\((required|optional)\)|\*+/gi;

export interface NormalizeOptions {
  /** Removed wherever it appears, so "Why Acme?" and "Why Globex?" normalise alike. */
  readonly companyName?: string;
}

function fold(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function stripPunctuation(text: string): string {
  return text
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function normalizeQuestion(text: string, options: NormalizeOptions = {}): string {
  let out = fold(text.slice(0, MAX_INPUT)).replace(REQUIRED_MARKERS, ' ');
  out = stripPunctuation(out);
  const company = options.companyName ? stripPunctuation(fold(options.companyName)) : '';
  if (company.length >= 2) {
    out = ` ${out} `.split(` ${company} `).join(' the company ').trim();
  }
  return out.replace(/\s+/g, ' ');
}
