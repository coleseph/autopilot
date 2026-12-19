/**
 * Gmail message payload to the classifier's input (T-504). Runs in memory only: the decoded text is
 * handed to `classifyMessage` and dropped; it is never logged, stored or put on a span.
 */
import type { EmailMessage } from '../classifier/classify.js';
import type { Message, MessagePart } from './types.js';

const MAX_TEXT = 200_000;

function header(part: MessagePart, name: string): string | undefined {
  const lower = name.toLowerCase();
  return part.headers?.find((h) => h.name.toLowerCase() === lower)?.value;
}

function headers(part: MessagePart, name: string): string[] {
  const lower = name.toLowerCase();
  return (part.headers ?? []).filter((h) => h.name.toLowerCase() === lower).map((h) => h.value);
}

function decode(data: string | undefined): string {
  if (data === undefined) return '';
  return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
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

/** Depth-first: the first text/plain part wins; otherwise the first text/html, converted. */
function bodyText(part: MessagePart, depth = 0): { plain?: string; html?: string } {
  if (depth > 10) return {};
  const type = (part.mimeType ?? '').toLowerCase();
  if (type === 'text/plain' && part.body?.data !== undefined)
    return { plain: decode(part.body.data) };
  if (type === 'text/html' && part.body?.data !== undefined)
    return { html: decode(part.body.data) };
  let html: string | undefined;
  for (const child of part.parts ?? []) {
    const got = bodyText(child, depth + 1);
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
