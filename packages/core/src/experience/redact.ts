/**
 * Redaction before the model (docs/design/T-203.md section 5.1). Contact details, the name line
 * and anything S3-shaped (CLAUDE.md: never sent to a model) are replaced with placeholders in a
 * copy of the normalized text. The result keeps an offset map so that spans the validator finds
 * in the redacted text can be mapped back to the original.
 */

/** `[EMAIL]`, `[PHONE]`, `[ADDRESS]`, `[NAME]`, `[REDACTED]` or `[URL_n]`. */
export type Placeholder = string;

export interface Redaction {
  /** The text the model sees. */
  readonly text: string;
  /** `[URL_n]` to the original URL, so a project's link can be restored locally. */
  readonly urls: ReadonlyMap<string, string>;
  /** Maps a `[start, end)` range of the redacted text to the original text. */
  toOriginal(start: number, end: number): [number, number];
}

interface Hit {
  start: number;
  end: number;
  replacement: Placeholder;
}

// Lines whose label marks S3 or S3-adjacent personal data; the whole line goes.
const S3_LINE =
  /^(?:- )?(?:gender|sex|marital status|nationality|religion|ethnicity|race|disability|disabilities|veteran(?: status)?|visa(?: status)?|ssn|social security(?: number| no\.?)?|social insurance number|date of birth|d\.?o\.?b\.?|born|age)\b.*$/gimu;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/gu;
const ID_NUMBER =
  /\b(?:ssn|sin|nino|passport(?: no\.?| number)?|national id(?: number)?|id number|driver'?s licen[cs]e(?: no\.?| number)?)(?:[ \t]*[:#])?[ \t]*[A-Z0-9][A-Z0-9 -]{4,18}[A-Z0-9]\b/giu;
const DOB_INLINE =
  /\b(?:dob|d\.o\.b\.|date of birth|born(?: on)?)(?:[ \t]*[:-])?[ \t]*(?:\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}|[A-Za-z]{3,9}\.? \d{1,2},? \d{4}|\d{1,2} [A-Za-z]{3,9}\.? \d{4})/giu;
// Lookbehinds pin each match to the start of a run, so scans stay linear (CodeQL js/polynomial-redos).
const EMAIL = /(?<![A-Z0-9._%+-])[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu;
const URL =
  /\b(?:https?:\/\/|www\.)[^\s<>()"]+|\b(?:linkedin\.com|github\.com|gitlab\.com)\/[^\s<>()"]+/giu;
const PHONE =
  /(?<![\d+])(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\) ?|\d{2,4}[ .-])\d{2,4}[ .-]?\d{3,4}\b/gu;
const STREET =
  /^(?:\d{1,6}[A-Za-z]?[ \t]+(?:[A-Za-z0-9.'-]+[ \t]+){0,5}(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|court|ct|way|place|pl|terrace|circle|highway|hwy|parkway|pkwy)\b\.?.{0,60}|(?:p\.? ?o\.?[ \t]+box)[ \t]+\d+.{0,60})$/gimu;

/**
 * The contact and number patterns that are safe on short chat messages (T-864 section 5). The
 * labelled-line, street and ID patterns above are for resumes and stay private: on a chat message
 * they delete ordinary requests ("Race car engineer" becomes "[REDACTED]").
 */
export const CONTACT_PATTERNS = { EMAIL, URL, PHONE, SSN, DOB_INLINE } as const;

function matches(text: string, re: RegExp, replacement: (m: string, i: number) => Placeholder) {
  const out: Hit[] = [];
  for (const m of text.matchAll(re)) {
    out.push({
      start: m.index,
      end: m.index + m[0].length,
      replacement: replacement(m[0], m.index),
    });
  }
  return out;
}

function trimUrl(text: string, hit: Hit): Hit {
  let end = hit.end;
  while (end > hit.start && /[.,;:!?'")\]]/u.test(text[end - 1] ?? '')) end -= 1;
  return { ...hit, end };
}

/** Phone candidates must hold 10 to 15 digits, so date ranges and numbers in bullets stay. */
export function isPhone(m: string): boolean {
  const digits = m.replace(/\D/gu, '').length;
  return digits >= 10 && digits <= 15;
}

/** Earlier (higher-priority) hits win; later overlapping hits are dropped. */
function merge(groups: Hit[][]): Hit[] {
  const kept: Hit[] = [];
  for (const group of groups) {
    for (const h of group) {
      if (h.end <= h.start) continue;
      if (kept.some((k) => h.start < k.end && k.start < h.end)) continue;
      kept.push(h);
    }
  }
  return kept.sort((a, b) => a.start - b.start);
}

/**
 * Redacts `text` (already normalized). `nameSpan` is the name line found by `findResumeName`.
 * S3-shaped content always goes first, so no later rule can leave part of it behind.
 */
export function redactForModel(
  text: string,
  nameSpan?: readonly [number, number] | null,
): Redaction {
  const urls = new Map<string, string>();
  let urlCount = 0;
  const groups: Hit[][] = [
    matches(text, S3_LINE, () => '[REDACTED]'),
    matches(text, DOB_INLINE, () => '[REDACTED]'),
    matches(text, SSN, () => '[REDACTED]'),
    matches(text, ID_NUMBER, () => '[REDACTED]'),
    nameSpan ? [{ start: nameSpan[0], end: nameSpan[1], replacement: '[NAME]' }] : [],
    matches(text, EMAIL, () => '[EMAIL]'),
    matches(text, URL, () => '').map((h) => trimUrl(text, h)),
    matches(text, STREET, () => '[ADDRESS]'),
    matches(text, PHONE, () => '[PHONE]').filter((h) => isPhone(text.slice(h.start, h.end))),
  ];
  const hits = merge(groups).map((h) => {
    if (h.replacement !== '') return h;
    urlCount += 1;
    const key = `[URL_${String(urlCount)}]`;
    urls.set(key, text.slice(h.start, h.end));
    return { ...h, replacement: key };
  });
  return build(text, hits, urls);
}

interface Piece {
  redStart: number;
  redEnd: number;
  origStart: number;
  origEnd: number;
  placeholder: boolean;
}

function build(text: string, hits: Hit[], urls: Map<string, string>): Redaction {
  const pieces: Piece[] = [];
  let out = '';
  let cursor = 0;
  const push = (origStart: number, origEnd: number, chunk: string, placeholder: boolean) => {
    if (chunk.length === 0 && origEnd === origStart) return;
    pieces.push({
      redStart: out.length,
      redEnd: out.length + chunk.length,
      origStart,
      origEnd,
      placeholder,
    });
    out += chunk;
  };
  for (const h of hits) {
    push(cursor, h.start, text.slice(cursor, h.start), false);
    push(h.start, h.end, h.replacement, true);
    cursor = h.end;
  }
  push(cursor, text.length, text.slice(cursor), false);

  const at = (pos: number, side: 'start' | 'end'): number => {
    for (const p of pieces) {
      const inside = side === 'start' ? pos < p.redEnd : pos <= p.redEnd;
      if (pos >= p.redStart && inside) {
        if (p.placeholder) return side === 'start' ? p.origStart : p.origEnd;
        return p.origStart + (pos - p.redStart);
      }
    }
    return text.length;
  };
  return {
    text: out,
    urls,
    toOriginal: (start, end) => [at(start, 'start'), at(end, 'end')],
  };
}
