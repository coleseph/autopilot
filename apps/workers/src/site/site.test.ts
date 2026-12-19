/** T-605: portfolio site generator. Only public facts, fixed themes, no user HTML, checked links, takedown. */
import type { BankView, BankViewFact, BankViewItem } from '@autopilot/db';
import { describe, expect, it } from 'vitest';
import {
  TAKEDOWN_FILES,
  checkLink,
  checkSlug,
  createHostBlocklist,
  escapeHtml,
  exportBundle,
  publishSite,
  renderSite,
  selectPublicContent,
  takeDownSite,
  type SitePublisher,
  type SiteRegistry,
} from './index.js';

const scanner = createHostBlocklist(['evil.example', 'phish.test']);
const opts = { scanner, abuseUrl: 'https://autopilot.example/report' };

const item = (over: Partial<BankViewItem> = {}): BankViewItem => ({
  id: 'i1',
  kind: 'role',
  origin: 'user',
  employer: 'Acme',
  title: 'Backend Engineer',
  location: null,
  employmentType: null,
  startDate: '2021-03-01',
  startPrecision: 'month',
  endDate: null,
  endPrecision: null,
  isCurrent: true,
  ...over,
});
const fact = (over: Partial<BankViewFact> = {}): BankViewFact => ({
  id: 'f1',
  itemId: 'i1',
  text: 'Cut p95 latency by 40%',
  metricValue: null,
  metricUnit: null,
  tools: [],
  origin: 'user',
  neverUse: false,
  isPublic: true,
  verifiedAt: null,
  userEditedAt: null,
  sourceImportId: null,
  hasSpan: false,
  ...over,
});
const bank = (over: Partial<BankView> = {}): BankView => ({
  items: [item()],
  facts: [fact()],
  projects: [],
  skills: [],
  latestImportId: null,
  ...over,
});

describe('selectPublicContent (AC 1: only public facts)', () => {
  it('keeps public facts and drops private, never-use and empty ones', () => {
    const out = selectPublicContent(
      bank({
        facts: [
          fact({ id: 'a', text: 'Public win' }),
          fact({ id: 'b', text: 'Private detail', isPublic: false }),
          fact({ id: 'c', text: 'Never use this', neverUse: true }),
          fact({ id: 'd', text: '   ' }),
        ],
      }),
    );
    expect(out.roles).toHaveLength(1);
    expect(out.roles[0]?.highlights).toEqual(['Public win']);
    expect(JSON.stringify(out)).not.toMatch(/Private detail|Never use/);
  });

  it('omits a role with no public fact, so its title and employer are not exposed', () => {
    const out = selectPublicContent(
      bank({
        items: [item(), item({ id: 'i2', title: 'Secret Role', employer: 'Stealth Co' })],
        facts: [fact({ itemId: 'i2', isPublic: false })],
      }),
    );
    expect(out.roles).toEqual([]);
  });

  it('shows only projects marked public, and does not pull in the facts they reference', () => {
    const out = selectPublicContent(
      bank({
        facts: [fact({ id: 'x', text: 'Private fact', isPublic: false })],
        items: [],
        projects: [
          {
            id: 'p1',
            name: 'Open Tool',
            description: 'A CLI',
            url: 'https://github.com/a/b',
            factIds: ['x'],
            isPublic: true,
          },
          { id: 'p2', name: 'Hidden', description: null, url: null, factIds: [], isPublic: false },
        ],
      }),
    );
    expect(out.projects.map((p) => p.name)).toEqual(['Open Tool']);
    expect(JSON.stringify(out)).not.toContain('Private fact');
  });

  it('formats periods with their precision', () => {
    const out = selectPublicContent(bank());
    expect(out.roles[0]?.period).toBe('Mar 2021 to Present');
  });
});

describe('rendering', () => {
  const full = {
    name: 'Ada Lovelace',
    headline: 'Backend engineer',
    summary: 'I build reliable systems.',
    links: [{ kind: 'github', url: 'https://github.com/ada' }],
    roles: [
      {
        title: 'Backend Engineer',
        employer: 'Acme',
        period: 'Mar 2021 to Present',
        highlights: ['Cut p95 latency by 40%'],
      },
    ],
    projects: [{ name: 'Open Tool', description: 'A CLI', url: 'https://github.com/ada/tool' }],
  };

  it.each(['clean', 'dark', 'serif'] as const)('renders the %s theme (snapshot)', async (theme) => {
    const out = await renderSite({ ...full, theme }, opts);
    expect(out.files['index.html']).toMatchSnapshot();
    expect(out.files['style.css']).toMatchSnapshot();
    expect(Object.keys(out.files).sort()).toEqual(['index.html', 'robots.txt', 'style.css']);
  });

  it('escapes hostile text and never emits script, handlers or javascript: links', async () => {
    const out = await renderSite(
      {
        name: '<script>alert(1)</script>',
        headline: '"><img src=x onerror=alert(1)>',
        summary: "</p><iframe src='https://evil.example'></iframe>",
        links: [{ kind: 'website', url: 'javascript:alert(1)' }],
        roles: [{ title: '<b>Boss</b>', highlights: ['<svg onload=alert(1)>'] }],
        projects: [
          { name: 'p', description: '&lt;already&gt;', url: 'data:text/html,<script>1</script>' },
        ],
      },
      opts,
    );
    const html = out.files['index.html'] ?? '';
    expect(html).not.toMatch(/<script|<img|<iframe|<svg|<b>/i);
    expect(html).not.toMatch(/javascript:|data:text/i);
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&amp;lt;already&amp;gt;');
    expect(out.droppedLinks.map((d) => d.reason).sort()).toEqual(['not_https', 'not_https']);
  });

  it('carries a CSP that forbids scripts, images and forms, and noindex by default', async () => {
    const html = (await renderSite(full, opts)).files['index.html'] ?? '';
    expect(html).toContain('default-src &#39;none&#39;');
    expect(html).toContain('script-src &#39;none&#39;');
    expect(html).toContain('noindex');
    expect(html).not.toMatch(/<script|style=|onclick|<form|<img/i);
    const open = (await renderSite({ ...full, indexable: true }, opts)).files;
    expect(open['index.html']).not.toContain('noindex');
  });

  it('puts rel protections on every outbound link and a report-abuse link on the page', async () => {
    const html = (await renderSite(full, opts)).files['index.html'] ?? '';
    const anchors = html.match(/<a [^>]*>/g) ?? [];
    expect(anchors.length).toBeGreaterThanOrEqual(3);
    for (const a of anchors)
      if (a.includes('href="https')) expect(a).toContain('noopener noreferrer nofollow ugc');
    expect(html).toContain('Report abuse');
  });

  it('drops blocked links, reports them, and still renders the project name as text', async () => {
    const out = await renderSite(
      { ...full, projects: [{ name: 'Free Prize', url: 'https://login.evil.example/x' }] },
      opts,
    );
    expect(out.droppedLinks).toEqual([{ label: 'Free Prize', reason: 'blocked' }]);
    const html = out.files['index.html'] ?? '';
    expect(html).toContain('<h3>Free Prize</h3>');
    expect(html).not.toContain('evil.example');
  });

  it('rejects input with unknown keys (no raw html or css field can be smuggled in)', async () => {
    await expect(renderSite({ ...full, customCss: 'body{}' }, opts)).rejects.toThrow();
    await expect(renderSite({ ...full, theme: 'neon' }, opts)).rejects.toThrow();
  });

  it('escapeHtml covers the five characters', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
  });
});

describe('link checks', () => {
  it.each([
    ['http://example.com', 'not_https'],
    ['https://user:pw@example.com', 'credentials'],
    ['https://127.0.0.1/x', 'ip_literal'],
    ['https://2130706433/x', 'ip_literal'],
    ['https://[::1]/x', 'ip_literal'],
    ['https://intranet/x', 'internal_host'],
    ['https://box.internal/x', 'internal_host'],
    ['https://xn--pple-43d.com/login', 'lookalike_host'],
    ['https://a.phish.test/x', 'blocked'],
    ['not a url', 'invalid'],
  ])('refuses %s as %s', async (url, reason) => {
    expect(await checkLink(url, scanner)).toEqual({ ok: false, reason });
  });

  it('accepts a normal https link', async () => {
    expect(await checkLink('https://github.com/ada', scanner)).toEqual({
      ok: true,
      url: 'https://github.com/ada',
    });
  });
});

describe('addresses, publishing and takedown', () => {
  it('rejects bad and reserved slugs', () => {
    expect(checkSlug('ada-lovelace')).toEqual({ ok: true, slug: 'ada-lovelace' });
    for (const s of ['a', '-ada', 'ada-', 'a--b', 'Ada Lovelace', 'ada.lovelace', 'x'.repeat(40)]) {
      expect(checkSlug(s)).toEqual({ ok: false, reason: 'format' });
    }
    for (const s of ['login', 'Support', 'autopilot', 'api']) {
      expect(checkSlug(s)).toEqual({ ok: false, reason: 'reserved' });
    }
  });

  function memory() {
    const sites = new Map<string, Record<string, string>>();
    const down = new Map<string, string>();
    const publisher: SitePublisher = {
      put: (slug, files) => {
        sites.set(slug, { ...files });
        return Promise.resolve();
      },
      remove: (slug) => {
        sites.delete(slug);
        return Promise.resolve();
      },
    };
    const registry: SiteRegistry = {
      isTakenDown: (slug) => Promise.resolve(down.has(slug)),
      markTakenDown: (slug, reason) => {
        down.set(slug, reason);
        return Promise.resolve();
      },
    };
    return { sites, down, deps: { publisher, registry } };
  }

  it('publishes, then a takedown replaces the content and blocks re-publishing the address', async () => {
    const m = memory();
    await publishSite(m.deps, 'ada', { 'index.html': 'hi' });
    expect(m.sites.get('ada')).toEqual({ 'index.html': 'hi' });
    await takeDownSite(m.deps, 'ada', 'abuse');
    expect(m.sites.get('ada')).toEqual(TAKEDOWN_FILES);
    expect(m.down.get('ada')).toBe('abuse');
    await expect(publishSite(m.deps, 'ada', { 'index.html': 'again' })).rejects.toThrow(
      /taken_down/,
    );
  });

  it('refuses reserved addresses on publish', async () => {
    await expect(publishSite(memory().deps, 'login', {})).rejects.toThrow(/reserved/);
  });

  it('exports a bundle with a README for GitHub Pages', () => {
    const b = exportBundle({ 'index.html': 'x' });
    expect(Object.keys(b).sort()).toEqual(['README.md', 'index.html']);
  });
});
