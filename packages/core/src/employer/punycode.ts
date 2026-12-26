/**
 * Punycode decoding (RFC 3492) for one `xn--` domain label, so a look-alike check can read the
 * letters an IDNA domain really spells. Decoding only: a claim arrives already in A-label form.
 */
const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 128;

function adapt(delta: number, count: number, first: boolean): number {
  let d = first ? Math.floor(delta / DAMP) : Math.floor(delta / 2);
  d += Math.floor(d / count);
  let k = 0;
  while (d > ((BASE - T_MIN) * T_MAX) / 2) {
    d = Math.floor(d / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + SKEW));
}

function digitOf(code: number): number {
  if (code >= 48 && code <= 57) return code - 22;
  if (code >= 97 && code <= 122) return code - 97;
  if (code >= 65 && code <= 90) return code - 65;
  return -1;
}

function threshold(k: number, bias: number): number {
  if (k <= bias) return T_MIN;
  return k >= bias + T_MAX ? T_MAX : k - bias;
}

/** One variable-length integer: the value added to `i`, and where the next one starts. */
function readDelta(input: string, start: number, i: number, bias: number): [number, number] | null {
  let value = i;
  let weight = 1;
  let pos = start;
  for (let k = BASE; ; k += BASE) {
    const digit = digitOf(input.charCodeAt(pos));
    pos += 1;
    if (digit < 0) return null;
    value += digit * weight;
    const t = threshold(k, bias);
    if (digit < t) return [value, pos];
    weight *= BASE - t;
  }
}

/** The label with its punycode decoded; a label that is not valid punycode comes back unchanged. */
export function decodeLabel(label: string): string {
  if (!label.startsWith('xn--')) return label;
  const input = label.slice(4);
  const basicEnd = input.lastIndexOf('-');
  const out: number[] = Array.from(basicEnd > 0 ? input.slice(0, basicEnd) : '', (c) =>
    c.charCodeAt(0),
  );
  let n = INITIAL_N;
  let bias = INITIAL_BIAS;
  let i = 0;
  let pos = basicEnd > 0 ? basicEnd + 1 : 0;
  while (pos < input.length) {
    const read = readDelta(input, pos, i, bias);
    if (read === null) return label;
    const [value, next] = read;
    const count = out.length + 1;
    bias = adapt(value - i, count, i === 0);
    n += Math.floor(value / count);
    i = value % count;
    if (n > 0x10ffff) return label;
    out.splice(i, 0, n);
    i += 1;
    pos = next;
  }
  return String.fromCodePoint(...out);
}
