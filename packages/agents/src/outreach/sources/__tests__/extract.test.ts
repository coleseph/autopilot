import { describe, expect, it } from 'vitest';
import { companyMailbox, extractCandidates, plausibleName } from '../extract.js';
import { MALFORMED, SITE_CARDS, SITE_JSONLD, SITE_MAILTO, SITE_TEAM_LINKS } from './fixtures.js';

const DOMAIN = 'acme.example';
const URL_ = 'https://acme.example/team';
const summary = (html: string) =>
  extractCandidates(html, DOMAIN, URL_).map((c) => [c.name, c.roleTitle, c.email]);

describe('extractCandidates (golden, test 3)', () => {
  it('reads schema.org Person JSON-LD, keeping only mailto addresses on the company domain', () => {
    expect(summary(SITE_JSONLD)).toEqual([
      ['Dana Whitfield', 'VP of Engineering', 'dana@acme.example'],
      ['Lee Park', 'Technical Recruiter', null], // a bare address is not a mailto: ignored
      ['Outsider', 'Engineer', null], // off-domain address dropped, person kept without one
    ]);
  });

  it('reads mailto links: role addresses become role-only candidates, people keep their card', () => {
    expect(summary(SITE_MAILTO)).toEqual([
      [null, null, 'recruiting@acme.example'],
      [null, null, 'careers+eu@acme.example'],
      ['Priya Nair', 'Engineering Manager', 'priya@acme.example'],
      ['Tom Okafor', 'Senior Software Engineer', 'tom@acme.example'],
    ]);
  });

  it('ignores addresses on other domains and unattached addresses such as sales@', () => {
    const emails = extractCandidates(SITE_MAILTO, DOMAIN, URL_).map((c) => c.email);
    expect(emails).not.toContain('someone@other.example');
    expect(emails).not.toContain('sales@acme.example');
  });

  it('stores a person shown without an address as email null, and ignores obfuscated text', () => {
    expect(summary(SITE_CARDS)).toEqual([
      ['Grace Liu', 'Head of Data', null],
      ['Marcus Bell', 'Recruiter', null],
    ]);
    const all = JSON.stringify(extractCandidates(SITE_CARDS, DOMAIN, URL_));
    expect(all).not.toContain('sam');
    expect(all).not.toContain('R2-D2');
  });

  it('keeps no off-domain link: the source URL is the page we fetched', () => {
    const cs = extractCandidates(SITE_TEAM_LINKS, DOMAIN, URL_);
    expect(cs.map((c) => c.name)).toEqual(['Ines Duarte']);
    expect(cs.every((c) => c.sourceUrl === URL_)).toBe(true);
    const json = JSON.stringify(cs);
    for (const bad of ['linkedin', 'licdn', 'github', 'glassdoor']) expect(json).not.toContain(bad);
  });

  it('survives malformed HTML, empty input and oversized input', () => {
    expect(() => extractCandidates(MALFORMED, DOMAIN, URL_)).not.toThrow();
    expect(extractCandidates('', DOMAIN, URL_)).toEqual([]);
    expect(extractCandidates('x'.repeat(1_600_000), DOMAIN, URL_)).toEqual([]);
  });

  it('survives very deep nesting', () => {
    const deep = `${'<div>'.repeat(5_000)}<a href="mailto:x@acme.example">x</a>`;
    expect(() => extractCandidates(deep, DOMAIN, URL_)).not.toThrow();
  });

  it('caps candidates per page', () => {
    const many = Array.from(
      { length: 80 },
      (_, i) =>
        `<div class="person"><h3>Person ${'a'.repeat(1 + (i % 20))}${'b'.repeat(i)}</h3></div>`,
    ).join('');
    expect(extractCandidates(many, DOMAIN, URL_).length).toBeLessThanOrEqual(30);
  });
});

describe('companyMailbox', () => {
  it.each([
    ['mailto:A@Acme.example', 'a@acme.example'],
    ['MAILTO:a@eu.acme.example?subject=x', 'a@eu.acme.example'],
    ['mailto:a%40acme.example', 'a@acme.example'],
  ])('accepts %s', (href, out) => {
    expect(companyMailbox(href, DOMAIN)).toBe(out);
  });
  it.each([
    'mailto:a@evilacme.example',
    'mailto:a@acme.example.evil.test',
    'mailto:a@acme.example,b@acme.example',
    'mailto:a b@acme.example',
    'mailto:@acme.example',
    'mailto:a@@acme.example',
    'https://acme.example',
    'mailto:%zz@acme.example',
    'mailto:a<x>@acme.example',
  ])('refuses %s', (href) => {
    expect(companyMailbox(href, DOMAIN)).toBeNull();
  });
});

describe('plausibleName', () => {
  it('accepts names and refuses template-like or numeric strings', () => {
    expect(plausibleName("Anne-Marie O'Neil Jr.")).toBe("Anne-Marie O'Neil Jr.");
    expect(plausibleName('{{x}}')).toBeNull();
    expect(plausibleName('R2-D2')).toBeNull();
    expect(plausibleName('a@b')).toBeNull();
    expect(plausibleName('x')).toBeNull();
  });
});
