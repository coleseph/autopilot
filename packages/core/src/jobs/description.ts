/** Description handling for job normalization (T-306 section 3.5). Pure. */

/** Stored description cap; the knockout extractor still sees the full (capped) text. */
export const MAX_DESCRIPTION_CHARS = 60_000;

const EEO =
  /equal (employment )?opportunity|\beeo\b|affirmative action|reasonable accommodation|without regard to|protected (veteran|class)|does not discriminate|diversity (and|&) inclusion statement/i;

/** Caps and tidies the text that is stored on the job (no EEO stripping: knockouts need it). */
export function storedDescription(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const text = raw
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .replace(
      // eslint-disable-next-line no-control-regex -- strips control characters on purpose
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,
      '',
    )
    .trim();
  if (text === '') return null;
  return text.length > MAX_DESCRIPTION_CHARS ? text.slice(0, MAX_DESCRIPTION_CHARS) : text;
}

/** The text hashed for repost detection: whitespace collapsed, EEO boilerplate paragraphs removed. */
export function normalizeDescription(text: string): string {
  const kept = text
    .normalize('NFKC')
    .split(/\n+/)
    .filter((p) => !(p.length < 1_500 && EEO.test(p)));
  return kept.join('\n').replace(/\s+/g, ' ').trim().toLowerCase();
}
