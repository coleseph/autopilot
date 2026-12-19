/**
 * Resume text normalization (docs/design/T-203.md section 4.4). The normalized text is the only
 * text that fact spans point into, so this function is versioned: change it only with a new
 * NORMALIZER_VERSION, which affects new imports only (stored text is already normalized).
 */
export const NORMALIZER_VERSION = 'norm-1';

// Zero-width characters, the BOM and soft hyphens carry no text and break substring matching.
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF\u00AD]/gu;
// C0/C1 controls except tab and newline.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/gu;
// Non-ASCII bullet glyphs always mark a bullet; '-', '*' and '–' only when followed by a space.
const BULLET = /^(?:[•▪●◦‣·■□➢►]\s*|[-*–]\s+)/u;

/** NFKC, invisible and control characters removed, bullets as "- ", single spaces, LF, at most 2 blank lines. */
export function normalizeResumeText(raw: string): string {
  const lines = raw
    .normalize('NFKC')
    .replace(/\r\n?/gu, '\n')
    .replace(INVISIBLE, '')
    .replace(CONTROL, '')
    .split('\n')
    .map((line) => {
      const collapsed = line.replace(/[ \t\u00A0\u2000-\u200A\u3000]+/gu, ' ').trim();
      return BULLET.test(collapsed) ? `- ${collapsed.replace(BULLET, '')}` : collapsed;
    });
  return lines
    .join('\n')
    .replace(/\n{4,}/gu, '\n\n\n')
    .trim();
}

/** Case, whitespace, quote and dash insensitive form, for comparing a model quote with the text. */
export function normalizeLoose(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’ʼ`]/gu, "'")
    .replace(/[“”]/gu, '"')
    .replace(/[‐‑‒–—―]/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** The form a fact's text_hash is computed over: loose form without a bullet or trailing punctuation. */
export function normalizeFactText(s: string): string {
  const loose = normalizeLoose(s).replace(/^- /u, '');
  // Trailing punctuation trimmed by hand: a regex anchored at $ is quadratic on long runs.
  let end = loose.length;
  while (end > 0 && ' .;,:!'.includes(loose.charAt(end - 1))) end -= 1;
  return loose.slice(0, end);
}

/** `normalize(employer) + '|' + normalize(title)`, the re-import match key (section 2.2). */
export function experienceMatchKey(employer: string | null, title: string): string {
  const clean = (v: string) =>
    normalizeLoose(v)
      .replace(/[^\p{L}\p{N} ]+/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim();
  return `${clean(employer ?? '')}|${clean(title)}`;
}
