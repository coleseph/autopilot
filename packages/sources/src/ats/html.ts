/**
 * Plain text from posting HTML (T-302). Output is only ever stored and sent to
 * matching as text, never rendered, so this strips tags and decodes entities;
 * it is not a sanitizer for HTML output. Every pass is linear in the input.
 */
const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
};

export function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      return Number.isInteger(code) &&
        code > 0 &&
        code <= 0x10ffff &&
        !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : ' ';
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

/** Removes tags without a backtracking regex: scan once, skipping `<...>` spans. */
function stripTags(html: string): string {
  let out = '';
  let i = 0;
  while (i < html.length) {
    const open = html.indexOf('<', i);
    if (open === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, open);
    const next = html[open + 1] ?? '';
    // Only treat `<` as a tag start when a tag name, `/` or `!` follows; else it is text.
    if (!/[a-zA-Z/!]/.test(next)) {
      out += '<';
      i = open + 1;
      continue;
    }
    const close = html.indexOf('>', open + 1);
    if (close === -1) break;
    const name = html
      .slice(open + 1, Math.min(close, open + 12))
      .replace(/^\//, '')
      .toLowerCase();
    if (/^(br|p|div|li|ul|ol|h[1-6]|tr)\b/.test(name)) out += '\n';
    i = close + 1;
  }
  return out;
}

export function htmlToText(html: string, maxLength = 100_000): string {
  // Greenhouse sends the description as entity-escaped HTML, so decode once, then strip tags.
  const text = decodeEntities(stripTags(decodeEntities(html)))
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > maxLength ? text.slice(0, maxLength) : text;
}
