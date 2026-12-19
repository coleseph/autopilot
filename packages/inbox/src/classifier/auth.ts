/**
 * Sender authentication from Authentication-Results (RFC 8601), for AB-12: an ATS domain is trusted
 * only when the receiving server says DMARC passed for the From domain, or DKIM passed with a
 * signing domain aligned to it. Only headers stamped by our receiving server's authserv-id count;
 * a sender can add its own Authentication-Results header, and those are ignored.
 */
export const GMAIL_AUTHSERV_ID = 'mx.google.com';

interface Result {
  readonly method: string;
  readonly result: string;
  readonly props: Readonly<Record<string, string>>;
}

/** Removes RFC 5322 comments in one linear pass (nested parentheses included). */
function stripComments(text: string): string {
  let depth = 0;
  let out = '';
  for (const ch of text) {
    if (ch === '(') {
      if (depth === 0) out += ' ';
      depth += 1;
    } else if (ch === ')' && depth > 0) depth -= 1;
    else if (depth === 0) out += ch;
  }
  return out;
}

function parseResults(header: string): { authserv: string; results: Result[] } {
  const [authserv = '', ...rest] = header.split(';');
  const results: Result[] = [];
  for (const part of rest) {
    const m = /^\s*([a-z0-9-]+)\s*=\s*([a-z]+)\b(.*)$/i.exec(stripComments(part));
    if (!m) continue;
    const props: Record<string, string> = {};
    for (const token of (m[3] ?? '').split(/\s+/)) {
      const eq = token.indexOf('=');
      if (eq <= 0) continue;
      const key = token.slice(0, eq).toLowerCase();
      if (!/^[a-z]+\.[a-z-]+$/.test(key)) continue;
      props[key] = token
        .slice(eq + 1)
        .replace(/^"|"$/g, '')
        .toLowerCase();
    }
    results.push({
      method: (m[1] ?? '').toLowerCase(),
      result: (m[2] ?? '').toLowerCase(),
      props,
    });
  }
  return { authserv: authserv.trim().split(/\s+/)[0]?.toLowerCase() ?? '', results };
}

function aligned(signing: string | undefined, from: string): boolean {
  if (signing === undefined || signing === '') return false;
  const d = signing.replace(/^@/, '').replace(/^.*@/, '');
  if (!d.includes('.')) return false;
  return d === from || from.endsWith(`.${d}`) || d.endsWith(`.${from}`);
}

/** True when a trusted Authentication-Results header shows DMARC pass for, or aligned DKIM pass with, `fromDomain`. */
export function isSenderAuthenticated(
  headers: readonly string[],
  fromDomain: string,
  authservId: string = GMAIL_AUTHSERV_ID,
): boolean {
  const from = fromDomain.toLowerCase();
  for (const h of headers) {
    const { authserv, results } = parseResults(h);
    if (authserv !== authservId.toLowerCase()) continue;
    for (const r of results) {
      if (r.result !== 'pass') continue;
      if (r.method === 'dmarc' && r.props['header.from'] === from) return true;
      if (
        r.method === 'dkim' &&
        (aligned(r.props['header.d'], from) || aligned(r.props['header.i'], from))
      )
        return true;
    }
  }
  return false;
}
