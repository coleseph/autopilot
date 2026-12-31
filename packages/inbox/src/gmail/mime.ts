/**
 * Gmail message payload to the classifier's input (T-504). Runs in memory only: the decoded text is
 * handed to `classifyMessage` and dropped; it is never logged, stored or put on a span.
 */
import type { EmailMessage } from '../classifier/classify.js';
import type { Message, MessagePart } from './types.js';

const MAX_TEXT = 200_000;
/**
 * The most base64 characters decoded from one body part (CO-18): enough for the HTML cap below
 * (MAX_TEXT * 2 characters, up to 4 bytes each in UTF-8), so a 25 MB part is never decoded whole.
 * A multiple of 4, so the prefix is whole base64 quanta.
 */
export const MAX_ENCODED = Math.ceil((MAX_TEXT * 2 * 4 * 4) / 3 / 4) * 4;
/** The most MIME parts one message walk visits (CO-18): a message with endless parts stays cheap. */
export const MAX_PARTS = 200;

function header(part: MessagePart, name: string): string | undefined {
  const lower = name.toLowerCase();
  return part.headers?.find((h) => h.name.toLowerCase() === lower)?.value;
}

function headers(part: MessagePart, name: string): string[] {
  const lower = name.toLowerCase();
  return (part.headers ?? []).filter((h) => h.name.toLowerCase() === lower).map((h) => h.value);
}

/** Base64url to text, pure JS, bounded: only the first MAX_ENCODED characters are decoded. */
export function decodePart(data: string | undefined): string {
  if (data === undefined) return '';
  const head = data.slice(0, MAX_ENCODED);
  return Buffer.from(head.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

const ENTITIES: Readonly<Record<string, string>> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};
const BLOCK = /^\/?(p|div|li|tr|br|h[1-6])\b/i;

/** Linear-time HTML to text: tags are found with indexOf, never with backtracking patterns. */
export function htmlToText(input: string): string {
  const html = input.slice(0, MAX_TEXT * 2);
  const lower = html.toLowerCase();
  let out = '';
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    const gt = html.indexOf('>', lt + 1);
    if (gt < 0) break;
    const tag = html.slice(lt + 1, Math.min(gt, lt + 2_001));
    const name = /^\/?([a-z0-9]+)/i.exec(tag)?.[1]?.toLowerCase() ?? '';
    i = gt + 1;
    if ((name === 'script' || name === 'style') && !tag.startsWith('/')) {
      const close = lower.indexOf(`</${name}`, i);
      i = close < 0 ? html.length : close;
      continue;
    }
    if (name === 'a') {
      const href = /\bhref\s*=\s*"([^"]*)"/i.exec(tag)?.[1];
      if (href !== undefined) out += ` ${href} `;
    }
    out += BLOCK.test(tag) ? '\n' : ' ';
  }
  return out.replace(/&(nbsp|amp|lt|gt|quot|#39);/gi, (m) => ENTITIES[m.toLowerCase()] ?? m);
}

/**
 * Depth-first: the first text/plain part wins; otherwise the first text/html, converted. At most
 * 10 levels deep and MAX_PARTS parts in all (`budget` is shared by the whole walk).
 */
function bodyText(
  part: MessagePart,
  depth = 0,
  budget = { left: MAX_PARTS },
): { plain?: string; html?: string } {
  if (depth > 10 || budget.left <= 0) return {};
  budget.left -= 1;
  const type = (part.mimeType ?? '').toLowerCase();
  if (type === 'text/plain' && part.body?.data !== undefined)
    return { plain: decodePart(part.body.data) };
  if (type === 'text/html' && part.body?.data !== undefined)
    return { html: decodePart(part.body.data) };
  let html: string | undefined;
  for (const child of part.parts ?? []) {
    if (budget.left <= 0) break;
    const got = bodyText(child, depth + 1, budget);
    if (got.plain !== undefined) return got;
    html ??= got.html;
  }
  return html === undefined ? {} : { html };
}

export function toEmailMessage(message: Message): EmailMessage {
  const p = message.payload;
  const body = bodyText(p);
  const text = body.plain ?? (body.html === undefined ? '' : htmlToText(body.html));
  return {
    from: (header(p, 'From') ?? '').slice(0, 1_000),
    subject: (header(p, 'Subject') ?? '').slice(0, 10_000),
    text: text.slice(0, MAX_TEXT),
    authenticationResults: headers(p, 'Authentication-Results')
      .slice(0, 50)
      .map((h) => h.slice(0, 10_000)),
  };
}

/**
 * The first inline `text/calendar` part, decoded and bounded (T-847), or null. A part that Gmail
 * serves as an attachment id (no inline data) is not fetched. Same part and depth budget as the body.
 */
export function calendarText(message: Message): string | null {
  const budget = { left: MAX_PARTS };
  const walk = (part: MessagePart, depth: number): string | null => {
    if (depth > 10 || budget.left <= 0) return null;
    budget.left -= 1;
    const type = (part.mimeType ?? '').toLowerCase();
    if ((type === 'text/calendar' || type === 'application/ics') && part.body?.data !== undefined)
      return decodePart(part.body.data);
    for (const child of part.parts ?? []) {
      const got = walk(child, depth + 1);
      if (got !== null) return got;
    }
    return null;
  };
  return walk(message.payload, 0);
}
