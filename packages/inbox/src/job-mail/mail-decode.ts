/**
 * Turning the encodings of raw mail into text (T-1014 part 3): character sets, base64,
 * quoted-printable, encoded words in headers, and the From header. Every function is one pass over
 * hostile input, bounded by its caller, in plain JavaScript.
 */

/** The label a sender wrote, or Windows-1252, which reads every byte as something. */
export function decodeCharset(bytes: Uint8Array, label: string | undefined): string {
  const name = (label ?? 'utf-8').trim().toLowerCase();
  try {
    // us-ascii is a name for windows-1252 here; mail that says so is often UTF-8 in truth.
    return new TextDecoder(name === 'us-ascii' ? 'utf-8' : name).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

const hex = (c: number | undefined): number => {
  if (c === undefined) return -1;
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x37;
  if (c >= 0x61 && c <= 0x66) return c - 0x57;
  return -1;
};

/** Quoted-printable to bytes. `word`: the form in headers, where `_` is a space. */
export function decodeQuotedPrintable(bytes: Uint8Array, word = false): Uint8Array {
  const out = new Uint8Array(bytes.length);
  let n = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    const c = bytes[i] ?? 0;
    if (word && c === 0x5f) out[n++] = 0x20;
    else if (c !== 0x3d) out[n++] = c;
    else if (bytes[i + 1] === 0x0a) i += 1;
    else if (bytes[i + 1] === 0x0d && bytes[i + 2] === 0x0a) i += 2;
    else {
      const [hi, lo] = [hex(bytes[i + 1]), hex(bytes[i + 2])];
      // Not an escape: kept as it stands, as mail programs do.
      if (hi < 0 || lo < 0) out[n++] = c;
      else {
        out[n++] = hi * 16 + lo;
        i += 2;
      }
    }
  }
  return out.subarray(0, n);
}

export function decodeTransfer(bytes: Uint8Array, encoding: string): Uint8Array {
  if (encoding === 'base64') return Buffer.from(Buffer.from(bytes).toString('latin1'), 'base64');
  return encoding === 'quoted-printable' ? decodeQuotedPrintable(bytes) : bytes;
}

const WORD = /=\?([^?\s]{1,60})\?([bq])\?([^?\s]{0,2000})\?=/giu;

/** RFC 2047: `=?utf-8?q?Caf=C3=A9?=`. The space between two encoded words is not part of the text. */
export function decodeWords(value: string): string {
  let out = '';
  let last = 0;
  let afterWord = false;
  for (const m of value.matchAll(WORD)) {
    const between = value.slice(last, m.index);
    if (!afterWord || between.trim() !== '') out += between;
    const data = Buffer.from(m[3] ?? '', 'latin1');
    const bytes =
      (m[2] ?? '').toLowerCase() === 'b'
        ? decodeTransfer(data, 'base64')
        : decodeQuotedPrintable(data, true);
    out += decodeCharset(bytes, (m[1] ?? '').split('*')[0]);
    last = m.index + m[0].length;
    afterWord = true;
  }
  return out + value.slice(last);
}

/** Control characters become a space, so that no value can start a line of its own later. */
// eslint-disable-next-line no-control-regex -- control characters are what this removes
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu;
export const oneLine = (text: string): string => text.replace(CONTROL, ' ').trim();

export interface Sender {
  readonly name: string;
  readonly address: string;
}

const ADDRESS = /^[^\s<>()[\],;:"\\@]{1,64}@[a-z0-9.-]{1,253}$/iu;

/** The header outside quotes and comments, and what stood in the quotes. */
function outsideQuotes(value: string): { bare: string; quoted: string } | null {
  let bare = '';
  let quoted = '';
  let inQuote = false;
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charAt(i);
    if (c === '\\' && (inQuote || depth > 0)) {
      i += 1;
      if (inQuote) quoted += value.charAt(i);
    } else if (inQuote) {
      if (c === '"') inQuote = false;
      else quoted += c;
    } else if (c === '(') depth += 1;
    else if (c === ')' && depth > 0) depth -= 1;
    else if (depth > 0) continue;
    else if (c === '"') inQuote = true;
    else bare += c;
  }
  // An open quote or comment is read differently by every program: no sender.
  return inQuote || depth > 0 ? null : { bare, quoted };
}

/**
 * The one sender of a From header, or null when it does not name exactly one plain address. The
 * address is taken before the name is decoded: an encoded name may hold `<jobs@greenhouse.io>`,
 * and that must never be read as the address.
 */
export function senderOf(value: string): Sender | null {
  const parts = outsideQuotes(value);
  if (parts === null) return null;
  const { bare, quoted } = parts;
  const open = bare.indexOf('<');
  const angled = open >= 0;
  const address = (angled ? bare.slice(open + 1, bare.trimEnd().length - 1) : bare).trim();
  if (angled && !bare.trimEnd().endsWith('>')) return null;
  if (!ADDRESS.test(address) || (!angled && quoted !== '')) return null;
  const outside = angled ? bare.slice(0, open) : '';
  if (/[,;>]/u.test(outside)) return null;
  const name = oneLine(decodeWords(`${quoted} ${outside}`.trim())).replace(/[<>"\\]/gu, ' ');
  return { name: name.replace(/\s+/gu, ' ').trim().slice(0, 200), address: address.toLowerCase() };
}
