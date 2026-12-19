/** Small, linear-time text helpers for aggregator payloads (T-305). No regex backtracking on input. */

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#x27': "'",
  '#39': "'",
  '#x2F': '/',
  '#47': '/',
};

const BLOCK_TAGS = new Set(['p', 'br', 'li', 'div', 'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'pre']);

function decodeEntities(s: string): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s.charAt(i);
    if (ch === '&') {
      const end = s.indexOf(';', i + 1);
      if (end !== -1 && end - i <= 8) {
        const rep = ENTITIES[s.slice(i + 1, end)];
        if (rep !== undefined) {
          out += rep;
          i = end + 1;
          continue;
        }
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Strips tags with a single pass; block tags become newlines. Output is plain text. */
export function htmlToText(html: string, maxLength = 100_000): string {
  const src = html.length > maxLength * 4 ? html.slice(0, maxLength * 4) : html;
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src.charAt(i);
    if (ch === '<') {
      const end = src.indexOf('>', i + 1);
      if (end === -1) break;
      const raw = src
        .slice(i + 1, end)
        .trim()
        .toLowerCase();
      const name = (raw.startsWith('/') ? raw.slice(1) : raw).split(/[\s/]/, 1)[0] ?? '';
      if (BLOCK_TAGS.has(name)) out += '\n';
      i = end + 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  const lines = decodeEntities(out)
    .split('\n')
    .map((l) => l.trim());
  const kept: string[] = [];
  for (const l of lines) {
    if (l !== '' || kept[kept.length - 1] !== '') kept.push(l);
  }
  return kept.join('\n').trim().slice(0, maxLength);
}

/** First https URL in a text, or undefined. Scans by whitespace so cost stays linear. */
export function firstHttpsUrl(text: string): string | undefined {
  for (const token of text.split(/\s+/)) {
    const at = token.indexOf('https://');
    if (at === -1) continue;
    const candidate = token.slice(at).replace(/[)>.,;"']+$/, '');
    try {
      const u = new URL(candidate);
      if (u.protocol === 'https:' && u.username === '' && u.password === '') return u.href;
    } catch {
      /* not a URL */
    }
  }
  return undefined;
}

export function remoteTypeFrom(text: string): 'remote' | 'hybrid' | 'onsite' | undefined {
  const t = text.toLowerCase();
  if (t.includes('hybrid')) return 'hybrid';
  if (t.includes('remote')) return 'remote';
  if (t.includes('onsite') || t.includes('on-site')) return 'onsite';
  return undefined;
}

export function clip(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max);
}
