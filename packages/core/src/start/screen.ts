/**
 * The S3 screen for free text on the start page (T-864 section 5). It runs on the server, first,
 * on every free text; the raw text goes no further than this function.
 *
 * The result says THAT something was cut, never WHAT: "this guest mentioned a disability" is
 * itself S3. No caller may log or count results per guest. `unsure` means wording was found that
 * the rules could not cut cleanly: rules may read its text, and no model call is made.
 */
import { CONTACT_PATTERNS, isPhone } from '../experience/redact.js';
import {
  DOB_PATTERN,
  ID_PATTERN,
  JOB_PHRASES,
  SELF_PATTERNS,
  SSN_SPACED,
  STREET_PATTERN,
  TRIGGERS,
} from './screen.data.js';

export type Screened =
  | { readonly result: 'clean'; readonly text: string }
  | { readonly result: 'cut'; readonly text: string }
  | { readonly result: 'unsure'; readonly text: string };

/** The longest text the screen reads; the route refuses longer ones before this. */
export const MAX_SCREEN_CHARS = 2_000;

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF\u00AD]/gu;
const PUA_BASE = 0xe000;

function normalize(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(ZERO_WIDTH, '')
    .replace(/[\u2018\u2019\u201B\u02BC]/gu, "'")
    .replace(/[\u201C\u201D]/gu, '"')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, MAX_SCREEN_CHARS);
}

interface Cut {
  readonly text: string;
  /** True when a cut removed something that is S3 (SSN, date of birth, an ID). */
  readonly s3: boolean;
}

/** Step 2: contact details and numbers. Contact details alone keep the result `clean`. */
function cutNumbers(text: string): Cut {
  const { EMAIL, URL, PHONE, SSN, DOB_INLINE } = CONTACT_PATTERNS;
  let s3 = false;
  const mark = (): string => {
    s3 = true;
    return ' ';
  };
  let out = text
    .replace(ID_PATTERN, mark)
    .replace(SSN_SPACED, mark)
    .replace(DOB_PATTERN, mark)
    .replace(DOB_INLINE, mark)
    .replace(SSN, mark)
    .replace(EMAIL, ' ')
    .replace(URL, ' ')
    .replace(PHONE, (m) => (isPhone(m) ? ' ' : m));
  out = out.replace(STREET_PATTERN, ' ');
  return { text: out, s3 };
}

interface Masked {
  readonly text: string;
  readonly restore: (s: string) => string;
}

/** Step 3: job phrases are hidden from the next steps, and come back unchanged. */
function maskJobPhrases(text: string): Masked {
  const saved: string[] = [];
  let out = text;
  for (const re of JOB_PHRASES) {
    out = out.replace(re, (m) => {
      saved.push(m);
      return String.fromCodePoint(PUA_BASE + saved.length - 1);
    });
  }
  const restore = (s: string): string =>
    s.replace(/[\uE000-\uF8FF]/gu, (c) => saved[(c.codePointAt(0) ?? PUA_BASE) - PUA_BASE] ?? '');
  return { text: out, restore };
}

/** Step 4: a person speaking about themselves goes; the rest of the sentence stays. */
function cutSelf(text: string): { text: string; cut: boolean } {
  let out = text;
  let cut = false;
  for (const { re } of SELF_PATTERNS) {
    const next = out.replace(re, ' ');
    if (next !== out) cut = true;
    out = next;
  }
  return { text: out, cut };
}

/** Step 5: any trigger word that is left means the wording was found and not cut cleanly. */
function hasTrigger(text: string): boolean {
  return TRIGGERS.some(({ re }) => {
    re.lastIndex = 0;
    return re.test(text);
  });
}

/** A cut leaves a space and no placeholder, because a mark would tell the model that something was there. */
function tidy(text: string): string {
  return text
    .replace(/\s+([,.;:!?])/gu, '$1')
    .replace(/([,;:])(?:\s*[,;:])+/gu, '$1')
    .replace(/^(?:[\s,;:.-]|(?:and|but|so|also|then|now)\b)+/giu, '')
    .replace(/[\s,;:-]+$/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function screenStartText(raw: string): Screened {
  const numbers = cutNumbers(normalize(raw));
  const masked = maskJobPhrases(numbers.text);
  const self = cutSelf(masked.text);
  const text = tidy(masked.restore(self.text));
  if (hasTrigger(self.text)) {
    return { result: 'unsure', text };
  }
  return { result: numbers.s3 || self.cut ? 'cut' : 'clean', text };
}
