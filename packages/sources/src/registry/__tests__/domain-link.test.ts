/** T-894 AC 4: one test for each way the domain link check can fail, and one for success. */
import { describe, expect, it } from 'vitest';
import type { Fetcher, FetchResult } from '../../core/fetcher.js';
import type { RobotsCache } from '../../core/robots.js';
import { checkDomainLink, type DomainLinkCompany } from '../domain-link.js';

const acme: DomainLinkCompany = { id: 'c1', domain: 'acme.com', normalizedName: 'acme' };
const board = { ats: 'greenhouse', slug: 'acme' };
const link = (slug: string) => `<a href="https://job-boards.greenhouse.io/${slug}">jobs</a>`;

type Page = {
  body: string;
  status?: number;
  redirects?: string[];
  finalUrl?: string;
  headers?: Record<string, string>;
};

function world(pages: Record<string, Page>, blocked: string[] = []) {
  const requests: string[] = [];
  const fetcher: Fetcher = (req) => {
    requests.push(req.url);
    const p = pages[req.url];
    if (p === undefined) return Promise.reject(new Error('unreachable'));
    const res: FetchResult = {
      status: p.status ?? 200,
      url: p.finalUrl ?? req.url,
      notModified: false,
      headers: p.headers ?? { 'content-type': 'text/html' },
      body: Buffer.from(p.body),
      redirects: p.redirects ?? [],
    };
    return Promise.resolve(res);
  };
  const robots = {
    isAllowed: (u: URL) => Promise.resolve(!blocked.includes(u.href)),
  } as unknown as RobotsCache;
  return { deps: { fetcher, robots }, requests };
}
const run = (w: ReturnType<typeof world>, companies: DomainLinkCompany[] = [acme], name?: string) =>
  checkDomainLink(w.deps, { board, statedName: name, companies });

describe('T-894 domain_link check', () => {
  it('confirms a board linked from the front page', async () => {
    const w = world({ 'https://acme.com/': { body: link('acme') } });
    expect(await run(w)).toEqual({ kind: 'confirmed', companyId: 'c1' });
  });

  it('confirms a board linked from one careers page of the same domain', async () => {
    const w = world({
      'https://acme.com/': { body: '<a href="/careers">c</a>' },
      'https://acme.com/careers': { body: link('acme') },
    });
    expect(await run(w)).toEqual({ kind: 'confirmed', companyId: 'c1' });
    expect(w.requests).toEqual(['https://acme.com/', 'https://acme.com/careers']);
  });

  it('T-894 AC 4: compares the board address in one normal form, without letter case', async () => {
    const w = world({ 'https://acme.com/': { body: link('ACME') } });
    expect(await run(w)).toEqual({ kind: 'confirmed', companyId: 'c1' });
  });

  it('starts at the front door: nothing the user typed is fetched', async () => {
    const w = world({ 'https://acme.com/': { body: link('other') } });
    expect(await run(w)).toEqual({ kind: 'not_confirmed', reason: 'no_link' });
    expect(w.requests).toEqual(['https://acme.com/']);
  });

  it('does not follow a careers page on another domain', async () => {
    const w = world({
      'https://acme.com/': { body: '<a href="https://evil.example/careers">c</a>' },
      'https://evil.example/careers': { body: link('acme') },
    });
    expect(await run(w)).toEqual({ kind: 'not_confirmed', reason: 'no_link' });
    expect(w.requests).not.toContain('https://evil.example/careers');
  });

  it('refuses a front page that redirects to another domain', async () => {
    const w = world({
      'https://acme.com/': {
        body: link('acme'),
        redirects: ['https://acme.com/'],
        finalUrl: 'https://evil.example/',
      },
    });
    expect(await run(w)).toEqual({ kind: 'not_confirmed', reason: 'foreign_domain' });
  });

  it('refuses a redirect hop through another domain that comes back', async () => {
    const w = world({
      'https://acme.com/': {
        body: link('acme'),
        redirects: ['https://evil.example/x'],
        finalUrl: 'https://www.acme.com/',
      },
    });
    expect(await run(w)).toEqual({ kind: 'not_confirmed', reason: 'foreign_domain' });
  });

  it('refuses a page that links to four boards', async () => {
    const w = world({
      'https://acme.com/': { body: ['acme', 'b', 'c', 'd'].map(link).join('') },
    });
    expect(await run(w)).toEqual({ kind: 'not_confirmed', reason: 'too_many_boards' });
  });

  it('counts the boards of both pages together', async () => {
    const w = world({
      'https://acme.com/': { body: `${link('acme')}${link('b')}<a href="/jobs">j</a>` },
      'https://acme.com/jobs': { body: `${link('c')}${link('d')}` },
    });
    expect(await run(w)).toEqual({ kind: 'not_confirmed', reason: 'too_many_boards' });
  });

  it('needs a company whose name matches the board (punctuation and spaces ignored)', async () => {
    const w = world({ 'https://acme.com/': { body: link('acme') } });
    const other: DomainLinkCompany = { id: 'c2', domain: 'acme.com', normalizedName: 'globex' };
    expect(await run(w, [other])).toEqual({ kind: 'not_confirmed', reason: 'no_company' });
    expect(w.requests).toEqual([]);
    const spaced: DomainLinkCompany = { ...acme, normalizedName: 'a c-m e' };
    expect(await run(w, [spaced], 'ACME!')).toEqual({ kind: 'confirmed', companyId: 'c1' });
  });

  it('leaves two matching companies to staff', async () => {
    const w = world({
      'https://acme.com/': { body: link('acme') },
      'https://acme.io/': { body: link('acme') },
    });
    const twin: DomainLinkCompany = { id: 'c2', domain: 'acme.io', normalizedName: 'acme' };
    expect(await run(w, [acme, twin])).toEqual({ kind: 'staff_decides', companyIds: ['c1', 'c2'] });
  });

  it('tries at most three companies and three requests for each', async () => {
    const many = ['a', 'b', 'c', 'd'].map((x) => ({
      id: x,
      domain: `${x}acme.com`,
      normalizedName: 'acme',
    }));
    const w = world({});
    await run(w, many);
    expect(w.requests.length).toBeLessThanOrEqual(3);
  });

  it('is not confirmed when robots.txt refuses, and does not fetch', async () => {
    const w = world({ 'https://acme.com/': { body: link('acme') } }, ['https://acme.com/']);
    expect(await run(w)).toEqual({ kind: 'not_confirmed', reason: 'robots' });
    expect(w.requests).toEqual([]);
  });

  it('is not confirmed on a bot check or an error', async () => {
    const check = world({
      'https://acme.com/': {
        status: 403,
        body: 'Just a moment...',
        headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' },
      },
    });
    expect((await run(check)).kind).toBe('not_confirmed');
    const down = world({});
    expect(await run(down)).toEqual({ kind: 'not_confirmed', reason: 'unreachable' });
  });
});
