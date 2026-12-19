/**
 * What the model may see (T-502, data minimization). Quoted replies are dropped, addresses become
 * `[email]`, links become `[link:host]`, and runs of 4+ digits become `[number]`, so codes, phone
 * numbers and tracking tokens never leave our process. Lengths are capped to the route's limits.
 */
import { stripInvisible } from './normalize.js';

const SUBJECT_MAX = 300;
const BODY_MAX = 2_000;
/** Inputs are cut to this before any regex runs, so redaction cost is bounded whatever arrives. */
const SCAN_MAX = 8_000;

function redact(text: string): string {
  return text
    .replace(/\bhttps?:\/\/([^\s/?#<>"')]+)[^\s<>"')]*/gi, (_, host: string) => {
      const h = host.toLowerCase().replace(/:\d+$/, '').replace(/^.*@/, '');
      return `[link:${h}]`;
    })
    .split(/(\s+)/)
    .map((tok) => (tok.includes('@') && /\.[a-z]{2,}/i.test(tok) ? '[email]' : tok))
    .join('')
    .replace(/\+?\d[\d\s().-]{2,}\d/g, (m) => (m.replace(/\D/g, '').length >= 4 ? '[number]' : m));
}

function dropQuoted(body: string): string {
  const lines = body.split(/\r?\n/);
  const out: string[] = [];
  for (const line of lines) {
    if (/^\s*on .{4,200} wrote:\s*$/i.test(line) || /^-{2,}\s*original message/i.test(line)) break;
    if (/^\s*>/.test(line)) continue;
    out.push(line);
  }
  return out.join('\n');
}

export function minimizeSubject(subject: string): string {
  return redact(stripInvisible(subject.slice(0, SCAN_MAX)))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SUBJECT_MAX);
}

export function minimizeBody(body: string): string {
  return redact(stripInvisible(dropQuoted(body.slice(0, SCAN_MAX))))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, BODY_MAX);
}
