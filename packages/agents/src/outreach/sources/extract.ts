/**
 * Deterministic contact extraction from a company's own page (T-604 section 4.2). No model reads
 * the page and nothing is guessed. The extractor reads three things only:
 *   1. schema.org Person JSON-LD (name, jobTitle, and email when it is a `mailto:`);
 *   2. `mailto:` links whose address is on the company's domain, with the nearest card for a name
 *      and a role;
 *   3. person cards (elements marked team-member, person, staff and the like) with a heading and a
 *      role line, stored with no address.
 * No link on the page is followed or kept (the source URL is the page we fetched), and no address
 * is read from running text: obfuscated forms such as "name [at] domain" are ignored.
 */
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import type { ContactCandidate } from '../rank.js';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

export const MAX_HTML_CHARS = 1_500_000;
export const MAX_CANDIDATES_PER_PAGE = 30;
const MAX_JSON_LD_CHARS = 100_000;
const MAX_TEXT = 200;
const MAX_DEPTH = 64;

export const ROLE_LOCAL_PARTS: ReadonlySet<string> = new Set([
  'recruiting',
  'recruiter',
  'recruitment',
  'talent',
  'careers',
  'career',
  'jobs',
  'hiring',
  'engineering',
]);

const CARD_CLASSES: ReadonlySet<string> = new Set([
  'team-member',
  'team_member',
  'teammember',
  'member',
  'person',
  'staff',
  'bio',
  'profile',
]);
const ROLE_CLASS_HINTS = ['title', 'role', 'position', 'job'];
const HEADINGS: ReadonlySet<string> = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const BLOCK_CARDS: ReadonlySet<string> = new Set(['li', 'article', 'tr', 'section', 'div']);

const isElement = (n: Node): n is Element => 'tagName' in n;
const attr = (el: Element, name: string): string | undefined =>
  el.attrs.find((a) => a.name === name)?.value;

function children(n: Node): readonly Node[] {
  return 'childNodes' in n ? n.childNodes : [];
}

function textOf(n: Node, depth = 0): string {
  if (depth > MAX_DEPTH) return '';
  if (n.nodeName === '#text' && 'value' in n) return n.value;
  if (isElement(n) && (n.tagName === 'script' || n.tagName === 'style')) return '';
  return children(n)
    .map((c) => textOf(c, depth + 1))
    .join(' ');
}

const clean = (s: string): string =>
  s
    .split(/\s+/)
    .filter((p) => p !== '')
    .join(' ');

/** A person's name: letters, spaces, hyphens, apostrophes and dots; 2 to 80 characters. */
export function plausibleName(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const s = clean(raw);
  if (s.length < 2 || s.length > 80) return null;
  for (const ch of s) {
    const letter = ch.toLowerCase() !== ch.toUpperCase();
    if (!letter && ch !== ' ' && ch !== '-' && ch !== "'" && ch !== '’' && ch !== '.') return null;
  }
  return s;
}

function plausibleRole(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const s = clean(raw);
  if (s.length === 0 || s.length > MAX_TEXT || s.includes('@') || s.includes('{')) return null;
  return s;
}

/** `mailto:` target to a lowercase address on `domain`, or null. */
export function companyMailbox(href: string, domain: string): string | null {
  if (!href.toLowerCase().startsWith('mailto:')) return null;
  const rest = href.slice('mailto:'.length);
  const q = rest.indexOf('?');
  let addr = q === -1 ? rest : rest.slice(0, q);
  try {
    addr = decodeURIComponent(addr);
  } catch {
    return null;
  }
  addr = addr.trim().toLowerCase();
  if (addr.length > 254 || addr.includes(',') || addr.includes(' ')) return null;
  const at = addr.indexOf('@');
  if (at < 1 || at !== addr.lastIndexOf('@')) return null;
  const host = addr.slice(at + 1);
  if (host !== domain && !host.endsWith(`.${domain}`)) return null;
  for (const ch of addr.slice(0, at)) {
    const ok = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || '._+-'.includes(ch);
    if (!ok) return null;
  }
  return addr;
}

function* walk(n: Node, depth = 0): Generator<Element> {
  if (depth > MAX_DEPTH) return;
  if (isElement(n)) yield n;
  for (const c of children(n)) yield* walk(c, depth + 1);
}

function classTokens(el: Element): string[] {
  return (attr(el, 'class') ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t !== '');
}

/** Heading text and a role line inside a card element. */
function describeCard(card: Element): { name: string | null; role: string | null } {
  let name: string | null = null;
  let role: string | null = null;
  for (const el of walk(card)) {
    if (name === null && HEADINGS.has(el.tagName)) {
      name = plausibleName(textOf(el));
      continue;
    }
    if (role === null && el !== card) {
      const hinted = classTokens(el).some((t) => ROLE_CLASS_HINTS.some((h) => t.includes(h)));
      if (hinted) role = plausibleRole(textOf(el));
    }
  }
  if (role === null) {
    // The line after the heading: the first paragraph or span that is not the name.
    for (const el of walk(card)) {
      if ((el.tagName === 'p' || el.tagName === 'span') && !textOf(el).includes('@')) {
        const t = plausibleRole(textOf(el));
        if (t !== null && t !== name) {
          role = t;
          break;
        }
      }
    }
  }
  return { name, role };
}

function nearestCard(path: readonly Element[]): Element | null {
  for (let i = path.length - 1; i >= 0; i -= 1) {
    const el = path[i];
    if (el && BLOCK_CARDS.has(el.tagName)) {
      // Skip wrappers that hold several headings: that is a list of people, not one card.
      let headings = 0;
      for (const d of walk(el)) if (HEADINGS.has(d.tagName)) headings += 1;
      if (headings <= 1) return el;
    }
  }
  return null;
}

interface Found {
  readonly el: Element;
  readonly path: readonly Element[];
}

function collect(root: Node): { anchors: Found[]; cards: Element[]; ldJson: string[] } {
  const anchors: Found[] = [];
  const cards: Element[] = [];
  const ldJson: string[] = [];
  const visit = (n: Node, path: Element[], depth: number): void => {
    if (depth > MAX_DEPTH) return;
    if (isElement(n)) {
      if (n.tagName === 'a' && attr(n, 'href') !== undefined) {
        anchors.push({ el: n, path: [...path] });
      }
      if (n.tagName === 'script' && attr(n, 'type')?.toLowerCase() === 'application/ld+json') {
        const text = children(n)
          .map((c) => ('value' in c ? c.value : ''))
          .join('');
        if (text.length <= MAX_JSON_LD_CHARS) ldJson.push(text);
      }
      if (classTokens(n).some((t) => CARD_CLASSES.has(t))) cards.push(n);
      path.push(n);
      for (const c of children(n)) visit(c, path, depth + 1);
      path.pop();
      return;
    }
    for (const c of children(n)) visit(c, path, depth + 1);
  };
  visit(root, [], 0);
  return { anchors, cards, ldJson };
}

function ldPeople(json: string, domain: string): ContactCandidate[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return [];
  }
  const out: ContactCandidate[] = [];
  const visit = (v: unknown, depth: number): void => {
    if (depth > 8 || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const x of v as unknown[]) visit(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    const type = o['@type'];
    const isPerson = type === 'Person' || (Array.isArray(type) && type.includes('Person'));
    if (isPerson) {
      const name = plausibleName(typeof o['name'] === 'string' ? o['name'] : null);
      if (name !== null) {
        const jobTitle = plausibleRole(typeof o['jobTitle'] === 'string' ? o['jobTitle'] : null);
        const email = typeof o['email'] === 'string' ? companyMailbox(o['email'], domain) : null;
        out.push({ name, roleTitle: jobTitle, email, source: 'company_page', sourceUrl: null });
      }
    }
    for (const x of Object.values(o)) visit(x, depth + 1);
  };
  visit(data, 0);
  return out;
}

export function extractCandidates(
  html: string,
  domain: string,
  pageUrl: string,
): ContactCandidate[] {
  if (html.length === 0 || html.length > MAX_HTML_CHARS) return [];
  const { anchors, cards, ldJson } = collect(parse(html));
  const out: ContactCandidate[] = [];

  for (const json of ldJson) out.push(...ldPeople(json, domain));

  for (const { el, path } of anchors) {
    const addr = companyMailbox(attr(el, 'href') ?? '', domain);
    if (addr === null) continue;
    const local = addr.slice(0, addr.indexOf('@'));
    if (ROLE_LOCAL_PARTS.has(local.split('+')[0] ?? local)) {
      out.push({
        name: null,
        roleTitle: null,
        email: addr,
        source: 'company_page',
        sourceUrl: null,
      });
      continue;
    }
    const card = nearestCard([...path, el]);
    const { name, role } = card ? describeCard(card) : { name: null, role: null };
    // Link text is never a name ("Sales", "Email us"): only a card heading names a person.
    const person = name;
    if (person === null) continue; // an address with no person attached is not a contact
    out.push({
      name: person,
      roleTitle: role,
      email: addr,
      source: 'company_page',
      sourceUrl: null,
    });
  }

  for (const card of cards) {
    const { name, role } = describeCard(card);
    if (name !== null && role !== null) {
      out.push({ name, roleTitle: role, email: null, source: 'company_page', sourceUrl: null });
    }
  }

  // One entry per person: an entry with an address replaces the same name without one.
  const byKey = new Map<string, ContactCandidate>();
  for (const c of out) {
    const key = c.email ?? `${(c.name ?? '').toLowerCase()}|${(c.roleTitle ?? '').toLowerCase()}`;
    const prior = byKey.get(key);
    if (!prior || (prior.email === null && c.email !== null)) byKey.set(key, c);
  }
  const withAddress = new Set(
    [...byKey.values()]
      .filter((c) => c.email !== null && c.name !== null)
      .map((c) => c.name?.toLowerCase()),
  );
  const unique = [...byKey.values()].filter(
    (c) => c.email !== null || c.name === null || !withAddress.has(c.name.toLowerCase()),
  );
  return unique.slice(0, MAX_CANDIDATES_PER_PAGE).map((c) => ({ ...c, sourceUrl: pageUrl }));
}
