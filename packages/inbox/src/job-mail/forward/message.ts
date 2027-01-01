/**
 * The message we send on (T-1016 section 5). Hostile input, and a list of what goes in, not a filter:
 * every header of the result is written by us, from a value read and made one line. Only the three
 * content headers keep the sender's value, and only when each stands once and is short and clean.
 * The body is the original bytes from the empty line on, so a signed or encoded message stays whole.
 * It never throws; when the message cannot go whole, the result says `text`.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { decodeWords, oneLine, senderOf } from '../mail-decode.js';
import { readHeaders, type Header } from '../raw-mail.js';

export interface ForwardInput {
  readonly raw: Uint8Array;
  /** The employer's domain as `email_events` has it, already in xn-- form. */
  readonly senderDomain: string;
  readonly senderVerified: boolean;
  readonly markedSpam: boolean;
  /** The person's mailbox; empty in a text version, which the forwarder addresses when it sends. */
  readonly to: string;
  /** `replies@fwd.<domain>`. */
  readonly from: string;
  readonly productName: string;
  /** The domains that are ours, for Reply-To and for the recipient. Subdomains count. */
  readonly ourDomains: readonly string[];
  readonly messageId: string;
  readonly tripKey: Uint8Array;
  readonly now: Date;
}

export type ForwardResult =
  | { readonly kind: 'whole'; readonly bytes: Buffer }
  | { readonly kind: 'text'; readonly why: 'headers' | 'content' | 'cut' };

const CONTENT = ['mime-version', 'content-type', 'content-transfer-encoding'] as const;
/** What a content header may hold: printable ASCII only. */
const CONTENT_VALUE = /^[\x20-\x7e]{1,2000}$/u;
const LINE = 998;

/** The message id a valid mark names, or null. Constant-time; anything that is not exactly ours is null. */
export function verifyTrip(key: Uint8Array, header: string | null | undefined): string | null {
  const m =
    /^v1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9a-f]{32})$/u.exec(
      header ?? '',
    );
  if (m === null) return null;
  const id = m[1] ?? '';
  const want = Buffer.from(tripMark(key, id));
  const got = Buffer.from(m[2] ?? '');
  return got.length === want.length && timingSafeEqual(got, want) ? id : null;
}

/** The mark that says "this is a copy of something we sent" (section 7, loops). */
export const tripMark = (key: Uint8Array, messageId: string): string =>
  createHmac('sha256', key).update(`v1.${messageId}`).digest('hex').slice(0, 32);

export const tripHeader = (key: Uint8Array, messageId: string): string =>
  `v1.${messageId}.${tripMark(key, messageId)}`;

/** A value as encoded words: each at most 75 characters, never cutting a character in two. */
export function encodeValue(value: string): string {
  const clean = oneLine(value);
  if (/^[\x20-\x7e]*$/u.test(clean) && !clean.includes('=?')) return clean.slice(0, LINE - 20);
  const words: string[] = [];
  let chunk = '';
  const flush = () => {
    if (chunk !== '') words.push(`=?UTF-8?B?${Buffer.from(chunk, 'utf8').toString('base64')}?=`);
    chunk = '';
  };
  for (const ch of clean) {
    if (Buffer.byteLength(chunk + ch, 'utf8') > 45) flush();
    chunk += ch;
  }
  flush();
  return words.slice(0, 40).join('\r\n ');
}

const norm = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();

/** The display name: "Acme (acme.com) via Product", never a name that holds the product's name. */
export function displayName(
  senderName: string,
  domain: string,
  product: string,
  verified: boolean,
): string {
  if (!verified) return `Unverified sender via ${product}`;
  const name = oneLine(senderName)
    .replace(/[@<>"\\]|https?:\/\/\S*|www\.\S*/giu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 60);
  const usable = name !== '' && !norm(name).includes(norm(product));
  return `${usable ? `${name} ` : ''}(${domain}) via ${product}`;
}

const onOurs = (host: string, ours: readonly string[]): boolean => {
  const h = host.toLowerCase().replace(/\.$/u, '');
  return ours.some((d) => h === d.toLowerCase() || h.endsWith(`.${d.toLowerCase()}`));
};

/** At most 5 plain addresses, none on a domain of ours. */
export function replyTo(value: string | undefined, ours: readonly string[]): string[] {
  if (value === undefined) return [];
  const out: string[] = [];
  for (const part of decodeWords(value).split(',').slice(0, 10)) {
    const one = senderOf(part);
    if (one === null) continue;
    const host = one.address.slice(one.address.lastIndexOf('@') + 1);
    if (onOurs(host, ours)) continue;
    if (!out.includes(one.address)) out.push(one.address);
    if (out.length === 5) break;
  }
  return out;
}

const single = (headers: readonly Header[], name: string): string | undefined => {
  const found = headers.filter((h) => h.name === name);
  return found.length === 1 ? found[0]?.value : undefined;
};

const messageIdOf = (v: string | undefined): string | null => {
  const m = /^<[\x21-\x3d\x3f-\x7e]{1,200}>$/u.exec((v ?? '').trim());
  return m === null ? null : m[0];
};

/** The headers every forward has, whole or as text: all written by us, from values read and made one line. */
function commonLines(
  input: ForwardInput,
  headers: readonly Header[],
  senderName: string,
): string[] {
  const name = displayName(senderName, input.senderDomain, input.productName, input.senderVerified);
  const shown = `${input.markedSpam ? 'Possible spam: ' : ''}${name}`;
  const subject = decodeWords(single(headers, 'subject') ?? '');
  const refs = (single(headers, 'references') ?? '')
    .split(/\s+/u)
    .map((r) => messageIdOf(r))
    .filter((r): r is string => r !== null)
    .slice(-10);
  const id = messageIdOf(single(headers, 'message-id'));
  const reply = replyTo(single(headers, 'reply-to') ?? single(headers, 'from'), input.ourDomains);
  return [
    `From: ${encodeValue(shown)} <${input.from}>`,
    ...(input.to === '' ? [] : [`To: ${input.to}`]),
    `Subject: ${encodeValue(subject)}`,
    `Date: ${input.now.toUTCString()}`,
    ...(id === null ? [] : [`Message-ID: ${id}`]),
    ...(refs.length > 0 ? [`References: ${refs.join(' ')}`] : []),
    ...(reply.length > 0 ? [`Reply-To: ${reply.join(', ')}`] : []),
    'Auto-Submitted: auto-forwarded',
    'X-Auto-Response-Suppress: All',
    `X-Autopilot-Trip: ${tripHeader(input.tripKey, input.messageId)}`,
  ];
}

export type TextReason = 'virus' | 'unchecked' | 'too_large' | 'form_refused' | 'asked';

const REASON_WORDS: Readonly<Record<TextReason, string>> = {
  virus: 'the message had a file our check could not clear',
  unchecked: 'our check of the message did not finish',
  too_large: 'the message was too large to send whole',
  form_refused: 'your mailbox would not take the message whole',
  asked: 'you asked for a text version',
};

/**
 * The text version (section 5): the same From, Reply-To, Subject, Message-ID and References, and one
 * text/plain part in base64. On top stands one line: when it came, why it is text, and that files
 * are missing, with the advice to ask the employer for a link to them.
 */
export function buildTextForward(
  input: ForwardInput & {
    readonly text: string;
    readonly reason: TextReason;
    readonly receivedAt: Date;
  },
): Buffer {
  const bytes = Buffer.from(input.raw.buffer, input.raw.byteOffset, input.raw.byteLength);
  const { headers } = readHeaders(bytes, 0, false);
  const sender = senderOf(single(headers, 'from') ?? '');
  const top = `[${input.productName}: this came ${input.receivedAt.toUTCString()} as text only, because ${REASON_WORDS[input.reason]}. Files are not included; ask the employer for a link to them.]`;
  const body = Buffer.from(`${top}\r\n\r\n${input.text.replace(/\r?\n/gu, '\r\n')}\r\n`, 'utf8')
    .toString('base64')
    .replace(/(.{76})/gu, '$1\r\n');
  const lines = [
    ...commonLines(input, headers, sender?.name ?? ''),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
  ];
  return Buffer.from(`${lines.join('\r\n')}\r\n\r\n${body}\r\n`, 'latin1');
}

export function buildForward(input: ForwardInput): ForwardResult {
  const bytes = Buffer.from(input.raw.buffer, input.raw.byteOffset, input.raw.byteLength);
  const { headers, body, cut } = readHeaders(bytes, 0, false);
  if (cut) return { kind: 'text', why: 'cut' };
  const sender = senderOf(single(headers, 'from') ?? '');
  if (sender === null) return { kind: 'text', why: 'headers' };
  const content: string[] = [];
  for (const name of CONTENT) {
    const found = headers.filter((h) => h.name === name);
    if (found.length > 1) return { kind: 'text', why: 'content' };
    const v = found[0]?.value;
    if (v === undefined) continue;
    if (!CONTENT_VALUE.test(v)) return { kind: 'text', why: 'content' };
    content.push(`${name.replace(/(^|-)./gu, (c) => c.toUpperCase())}: ${v}`);
  }
  const lines = [...commonLines(input, headers, sender.name), ...content];
  const head = Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1');
  return { kind: 'whole', bytes: Buffer.concat([head, bytes.subarray(body)]) };
}
