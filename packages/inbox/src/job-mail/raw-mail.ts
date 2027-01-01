/**
 * Reads a message as it was received (T-1014 part 3, T-1013 section 3.3): the headers the sorter
 * needs, the text and the calendar part. Hostile input, so:
 * - one pass over the bytes, whatever the nesting: the open boundaries are a stack;
 * - at most MAX_PARTS parts, 10 levels, 100,000 lines that look like a boundary, 256 KB of headers,
 *   and as much of one part as MAX_TEXT characters can need;
 * - no native code, no attachment decoded, nothing fetched, no link opened;
 * - it never throws. What it cannot read is missing in the result.
 * It runs in a child process of its own without rights or secrets (apps/workers/src/inbound).
 */
import { htmlToText, MAX_PARTS } from '../gmail/mime.js';
import { decodeCharset, decodeTransfer, decodeWords, oneLine, senderOf } from './mail-decode.js';
import type { Sender } from './mail-decode.js';

export const RAW_MAIL_LIMITS = {
  depth: 10,
  boundaryLines: 100_000,
  headerBytes: 256 * 1024,
  /** Bytes read of one body part: 400,000 characters of HTML, 4 bytes each, in base64 with line ends. */
  partBytes: 2_300_000,
  text: 200_000,
} as const;

export interface RawMail {
  /** Null when the message does not name exactly one sender. */
  readonly from: Sender | null;
  readonly subject: string;
  readonly messageId: string | null;
  readonly text: string;
  readonly calendar: string | null;
  /** The address SES took it for, by the first Received line, which SES writes above all others. */
  readonly receivedFor: string | null;
  /** T-1016 section 7: the mark a forward of ours carries (`v1.<message id>.<mark>`), unchecked. */
  readonly trip?: string | undefined;
  /** A limit was reached: something in the message was not read. */
  readonly cut: boolean;
}

export interface Header {
  readonly name: string;
  readonly value: string;
}
interface Leaf {
  readonly headers: readonly Header[];
  readonly start: number;
}

const LF = 0x0a;
const latin1 = (b: Buffer): string => b.toString('latin1');

/** Reads headers from `start` to the empty line. In a part, a boundary line ends them too. */
export function readHeaders(
  bytes: Buffer,
  start: number,
  inPart: boolean,
): { headers: Header[]; body: number; cut: boolean } {
  const headers: Header[] = [];
  const end = Math.min(bytes.length, start + RAW_MAIL_LIMITS.headerBytes);
  let at = start;
  let lines: string[] = [];
  const flush = () => {
    const whole = lines.join(' ');
    const colon = whole.indexOf(':');
    if (colon > 0 && /^[!-9;-~]+[ \t]*$/u.test(whole.slice(0, colon)))
      headers.push({
        name: whole.slice(0, colon).trim().toLowerCase(),
        value: whole.slice(colon + 1).trim(),
      });
    lines = [];
  };
  while (at < end) {
    const lf = bytes.indexOf(LF, at);
    const stop = lf < 0 || lf > end ? end : lf;
    const line = latin1(bytes.subarray(at, stop)).replace(/\r$/u, '');
    if (inPart && line.startsWith('--')) break;
    at = Math.min(stop + 1, bytes.length);
    if (line === '') {
      flush();
      return { headers, body: at, cut: false };
    }
    if (/^[ \t]/u.test(line)) lines.push(line.trim());
    else {
      flush();
      lines.push(line);
    }
  }
  flush();
  return { headers, body: at, cut: at >= end && end < bytes.length };
}

const only = (headers: readonly Header[], name: string): string | undefined => {
  const found = headers.filter((h) => h.name === name);
  return found.length === 1 ? found[0]?.value : undefined;
};

/** `text/plain; charset="utf-8"` to the type and one parameter of it. */
function contentType(headers: readonly Header[]): { type: string; param: (n: string) => string } {
  const value = (only(headers, 'content-type') ?? 'text/plain').slice(0, 2_000);
  const type = (value.split(';')[0] ?? '').trim().toLowerCase();
  const param = (name: string): string => {
    const m = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^\\s;"]+))`, 'iu').exec(value);
    return m?.[1] ?? m?.[2] ?? '';
  };
  return { type, param };
}

/** Which open boundary the line closes, innermost first, and whether it is the last one of it. */
function boundaryAt(
  line: string,
  open: readonly string[],
): { level: number; last: boolean } | null {
  for (let i = open.length - 1; i >= 0; i -= 1) {
    const b = open[i] ?? '';
    if (line === `--${b}`) return { level: i, last: false };
    if (line === `--${b}--`) return { level: i, last: true };
  }
  return null;
}

/** Visits every part that holds content, in order. `false` from `visit` ends the walk. */
function walk(bytes: Buffer, visit: (leaf: Leaf, end: number) => boolean): boolean {
  const open: string[] = [];
  let parts = 0;
  const current: { leaf: Leaf | null } = { leaf: null };
  let cut = false;
  const start = (at: number, inPart: boolean): number => {
    parts += 1;
    const { headers, body, cut: short } = readHeaders(bytes, at, inPart);
    cut ||= short;
    const { type, param } = contentType(headers);
    const boundary = param('boundary').trimEnd();
    current.leaf = null;
    if (!type.startsWith('multipart/')) current.leaf = { headers, start: body };
    else if (boundary === '' || boundary.length > 200) cut = true;
    else if (open.length >= RAW_MAIL_LIMITS.depth) cut = true;
    else open.push(boundary);
    return body;
  };

  let at = start(0, false);
  for (let seen = 0; open.length > 0; seen += 1) {
    // A boundary is a line that starts with "--"; the first can follow the headers at once.
    const found: number =
      bytes[at] === 0x2d && bytes[at + 1] === 0x2d ? at : bytes.indexOf('\n--', at) + 1;
    if (found === 0) break;
    if (seen >= RAW_MAIL_LIMITS.boundaryLines) return true;
    const lf = bytes.indexOf(LF, found);
    const eol = lf < 0 ? bytes.length : lf;
    at = Math.min(eol + 1, bytes.length);
    const hit: ReturnType<typeof boundaryAt> =
      eol - found > 400 ? null : boundaryAt(latin1(bytes.subarray(found, eol)).trimEnd(), open);
    if (hit !== null) {
      if (current.leaf !== null && !visit(current.leaf, found)) return cut;
      current.leaf = null;
      open.length = hit.last ? hit.level : hit.level + 1;
      if (!hit.last) {
        if (parts >= MAX_PARTS) return true;
        at = start(at, true);
      }
    }
    if (at >= bytes.length) break;
    // Back onto the line end, so that the next line is found by the same search.
    if (hit === null || hit.last) at = Math.max(at - 1, 0);
  }
  if (current.leaf !== null) visit(current.leaf, bytes.length);
  return cut;
}

interface Body {
  plain?: string;
  html?: string;
  calendar?: string;
}

/** The first plain text with words in it, the first HTML and the first calendar are kept. */
function take(bytes: Buffer, leaf: Leaf, end: number, body: Body): { cut: boolean } {
  const { type, param } = contentType(leaf.headers);
  const attached = /^\s*attachment\b/iu.test(only(leaf.headers, 'content-disposition') ?? '');
  const kind =
    type === 'text/calendar' || type === 'application/ics'
      ? 'calendar'
      : attached
        ? null
        : type === 'text/plain'
          ? 'plain'
          : type === 'text/html'
            ? 'html'
            : null;
  if (kind === null || body[kind] !== undefined) return { cut: false };
  const stop = Math.min(end, leaf.start + RAW_MAIL_LIMITS.partBytes);
  const encoding = (only(leaf.headers, 'content-transfer-encoding') ?? '').trim().toLowerCase();
  const decoded = decodeCharset(
    decodeTransfer(bytes.subarray(leaf.start, stop), encoding),
    param('charset') || undefined,
  );
  if (kind !== 'plain' || decoded.trim() !== '') body[kind] = decoded;
  return { cut: stop < end };
}

/** `from … by … with SMTP id … for <a@b>; date`. Later Received lines are the sender's word. */
function receivedFor(headers: readonly Header[]): string | null {
  const value = headers.find((h) => h.name === 'received')?.value.slice(0, 2_000) ?? '';
  const m = /\sfor\s+<?([^\s<>;,]{1,320})>?\s*(?:;|$)/iu.exec(value);
  return m?.[1]?.includes('@') === true ? m[1].toLowerCase() : null;
}

/** One header, once, short and plain; anything else is no mark. */
function tripOf(headers: readonly Header[]): string | null {
  const v = only(headers, 'x-autopilot-trip')?.trim();
  return v !== undefined && /^[\x21-\x7e]{1,200}$/u.test(v) ? v : null;
}

function tripField(headers: readonly Header[]): { trip?: string } {
  const t = tripOf(headers);
  return t === null ? {} : { trip: t };
}

export function readRawMail(input: Uint8Array): RawMail {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const body: Body = {};
  let short = false;
  const { headers } = readHeaders(bytes, 0, false);
  const cut = walk(bytes, (leaf, end) => {
    short ||= take(bytes, leaf, end, body).cut;
    return body.plain === undefined || body.calendar === undefined;
  });
  const from = only(headers, 'from');
  const text = body.plain ?? (body.html === undefined ? '' : htmlToText(body.html));
  const messageId = only(headers, 'message-id')?.trim();
  return {
    from: from === undefined ? null : senderOf(from.slice(0, 10_000)),
    subject: oneLine(decodeWords((only(headers, 'subject') ?? '').slice(0, 10_000))).slice(
      0,
      10_000,
    ),
    messageId: messageId === undefined || messageId === '' ? null : messageId.slice(0, 1_000),
    text: text.slice(0, RAW_MAIL_LIMITS.text),
    calendar: body.calendar?.slice(0, RAW_MAIL_LIMITS.text) ?? null,
    receivedFor: receivedFor(headers),
    ...tripField(headers),
    cut: cut || short || text.length > RAW_MAIL_LIMITS.text,
  };
}
