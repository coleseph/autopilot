/**
 * The visitor's network address, normalised one way everywhere (T-802 design A6, A7). Pure: no I/O, no
 * node: imports, so the web, the API and tests share it.
 *
 * - `normalizeClientAddress`: a plain IPv4 or IPv6 literal, or null. Ports, brackets, zone ids and host
 *   names are no address. IPv4-mapped IPv6 becomes IPv4; IPv6 is canonical lowercase compressed form.
 * - `clientBucket`: the rate-limit and lockout key. IPv4 keys on the whole address, IPv6 on its /64, and no
 *   address on one shared `ip:unknown` bucket (a tight bucket, never a loose one).
 * - `auditPrefix`: the coarse prefix that is hashed into audit rows (IPv4 /24, IPv6 /48); '' for no address.
 */

const V4 = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/u;
const HEXTET = /^[0-9a-f]{1,4}$/u;

function parseV4(s: string): number[] | null {
  const m = V4.exec(s);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

/** Eight 16-bit groups, or null. Accepts `::` once and a trailing dotted IPv4. */
function parseV6(raw: string): number[] | null {
  const s = raw.toLowerCase();
  if (!s.includes(':') || /[^0-9a-f:.]/u.test(s)) return null;
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const side = (text: string): number[] | null => {
    if (text === '') return [];
    const out: number[] = [];
    const parts = text.split(':');
    for (const [i, part] of parts.entries()) {
      if (part.includes('.')) {
        const v4 = i === parts.length - 1 ? parseV4(part) : null;
        if (!v4) return null;
        out.push(((v4[0] ?? 0) << 8) | (v4[1] ?? 0), ((v4[2] ?? 0) << 8) | (v4[3] ?? 0));
      } else {
        if (!HEXTET.test(part)) return null;
        out.push(parseInt(part, 16));
      }
    }
    return out;
  };
  const head = side(halves[0] ?? '');
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const tail = side(halves[1] ?? '');
  if (!tail) return null;
  const missing = 8 - head.length - tail.length;
  // `::` stands for at least one group of zeros.
  return missing >= 1 ? [...head, ...Array<number>(missing).fill(0), ...tail] : null;
}

/** RFC 5952: the longest run (two or more) of zero groups becomes `::`, the leftmost on a tie. */
function formatV6(g: readonly number[]): string {
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = (n: number | undefined) => (n ?? 0).toString(16);
  if (bestLen < 2) return g.map(hex).join(':');
  const left = g.slice(0, bestStart).map(hex).join(':');
  const right = g
    .slice(bestStart + bestLen)
    .map(hex)
    .join(':');
  return `${left}::${right}`;
}

/** The address in its one canonical form, or null when `raw` is not a plain IPv4 or IPv6 literal. */
export function normalizeClientAddress(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (s === '' || s.length > 45) return null;
  const v4 = parseV4(s);
  if (v4) return v4.join('.');
  const g = parseV6(s);
  if (!g) return null;
  // ::ffff:a.b.c.d (IPv4-mapped) is the same visitor as a.b.c.d.
  if (g.slice(0, 5).every((n) => n === 0) && g[5] === 0xffff)
    return [(g[6] ?? 0) >> 8, (g[6] ?? 0) & 255, (g[7] ?? 0) >> 8, (g[7] ?? 0) & 255].join('.');
  return formatV6(g);
}

/** The groups of a normalised IPv6 address (it is canonical, so it re-parses). */
function groupsOf(ip: string): number[] {
  return parseV6(ip) ?? [];
}

/** The rate-limit and lockout key for a visitor (A7). */
export function clientBucket(raw: string | null | undefined): string {
  const ip = normalizeClientAddress(raw);
  if (ip === null) return 'ip:unknown';
  if (!ip.includes(':')) return `ip:${ip}`;
  const g = groupsOf(ip);
  return `ip6:${g
    .slice(0, 4)
    .map((n) => n.toString(16))
    .join(':')}::/64`;
}

/** The coarse prefix hashed into audit rows (IPv4 /24, IPv6 /48); '' when there is no address. */
export function auditPrefix(raw: string | null | undefined): string {
  const ip = normalizeClientAddress(raw);
  if (ip === null) return '';
  if (!ip.includes(':')) return `${ip.split('.').slice(0, 3).join('.')}.0/24`;
  const g = groupsOf(ip);
  return `${g
    .slice(0, 3)
    .map((n) => n.toString(16))
    .join(':')}::/48`;
}
