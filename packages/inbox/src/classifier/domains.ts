/**
 * Sender domains and links (T-502). Domain checks are suffix matches on registrable labels, so
 * `greenhouse-mail.io.evil.example` is never an ATS domain (AB-12).
 */
import { ATS_SENDER_DOMAINS } from '../filters/lexicons.js';

/** Hosts whose links mean "pick an interview time". */
export const SCHEDULING_HOSTS: readonly string[] = [
  'calendly.com',
  'goodtime.io',
  'cal.com',
  'savvycal.com',
  'zcal.co',
  'youcanbook.me',
  'calendar.app.google',
  'modernloop.io',
  'prelude.co',
  'gem.com',
];

/** Hosts whose links mean "complete an assessment". */
export const ASSESSMENT_HOSTS: readonly string[] = [
  'hackerrank.com',
  'codesignal.com',
  'codility.com',
  'testgorilla.com',
  'karat.com',
  'coderpad.io',
  'hirevue.com',
  'byteboard.dev',
  'qualified.io',
  'canditech.io',
  'vervoe.com',
  'criteriacorp.com',
  'mettl.com',
  'devskiller.com',
  'imocha.io',
  'codeinterview.io',
];

export function hostMatches(host: string, domains: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return domains.some((d) => h === d || h.endsWith(`.${d}`));
}

export function isAtsDomain(domain: string): boolean {
  return hostMatches(domain, ATS_SENDER_DOMAINS);
}

/** Contains an ATS brand label but is not an ATS domain: a lookalike worth flagging. */
export function isAtsLookalike(domain: string): boolean {
  if (isAtsDomain(domain)) return false;
  const d = domain.toLowerCase();
  return ATS_SENDER_DOMAINS.some((ats) => d.includes(ats.split('.')[0] ?? ats));
}

/** Lowercase domain of an RFC 5322 address ("Name <a@b.example>" or "a@b.example"), or null. */
export function senderDomainOf(from: string): string | null {
  const m = /<([^<>\s]+@[^<>\s]+)>\s*$/.exec(from) ?? /^\s*([^<>\s]+@[^<>\s]+)\s*$/.exec(from);
  const addr = m?.[1];
  if (addr === undefined) return null;
  const domain = addr
    .slice(addr.lastIndexOf('@') + 1)
    .toLowerCase()
    .replace(/\.$/, '');
  return /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)
    ? domain
    : null;
}

const URL_RE = /\bhttps?:\/\/([^\s/?#<>"')]+)([^\s<>"')]*)/gi;

export interface LinkRef {
  readonly host: string;
  readonly path: string;
}

export function linksIn(text: string): LinkRef[] {
  const out: LinkRef[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const host = (m[1] ?? '').toLowerCase().replace(/:\d+$/, '').replace(/^.*@/, '');
    out.push({ host, path: (m[2] ?? '').toLowerCase() });
  }
  return out;
}
