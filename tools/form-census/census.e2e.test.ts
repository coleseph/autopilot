/**
 * T-958 fixture e2e: the form census in a real browser, over the fake Greenhouse, Lever and Ashby
 * sites. It never leaves loopback.
 *
 * AC 2  a request that is not a GET (the application endpoint included) is blocked at the browser
 * AC 3  the report counts no check, a passive check and an interactive check, per system
 * AC 4  a live run needs an explicit flag (cli), so this test runs on fixtures only
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { startFixtureServer, type FixtureServer } from '../../fixtures/ats/src/server.js';
import { blockNonGet, createReadOnlyPage } from './browser.js';
import { runCensus, type CensusPolicy, type CensusSystem } from './census.js';
import { main } from './cli.js';

let server: FixtureServer;
let browser: Browser;
let site: Server;
let siteOrigin = '';
const hosts: string[] = [];
const agents: string[] = [];
const cookies: string[] = [];
const sitePort = (): number => (site.address() as AddressInfo).port;

// A page of its own with the two certifications T-955 asks about; the fixture sites have none.
const CERTIFY_PAGE = `<!doctype html><title>Apply</title><form>
<label>Name <input name="n" type="text"></label>
<label><input type="checkbox" name="c1"> I certify that the information provided in this application is true and complete</label>
<label>Did you use AI tools to complete this application?
<select name="ai"><option>Yes</option><option>No</option></select></label></form>`;

beforeAll(async () => {
  server = await startFixtureServer();
  browser = await chromium.launch();
  site = createServer((req, res) => {
    hosts.push(req.headers.host ?? '');
    agents.push(req.headers['user-agent'] ?? '');
    cookies.push(req.headers.cookie ?? '');
    if (req.url === '/redirect') {
      // Same server, other host name: to the policy this is another site.
      res.writeHead(302, { location: `http://localhost:${String(sitePort())}/landing` });
      res.end();
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end(CERTIFY_PAGE);
  });
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
  siteOrigin = `http://127.0.0.1:${String((site.address() as AddressInfo).port)}`;
});
afterAll(async () => {
  await browser.close();
  await server.close();
  await new Promise((r) => site.close(r));
});

/** The fixtures are on loopback over http: this lets 127.0.0.1 through for every system and nothing else. */
const loopbackOnly: CensusPolicy = { allows: (_system, url) => url.hostname === '127.0.0.1' };
const allow = { isAllowed: () => Promise.resolve(true) };
const immediate = { run: <T>(_host: string, fn: () => Promise<T>) => fn() };
const SYSTEMS3: CensusSystem[] = ['greenhouse', 'lever', 'ashby'];

describe('T-958 form census on the fixtures', () => {
  it('T-958 AC 4: counts no check, a passive check and an interactive check for each system', async () => {
    const log = { nonGet: 0, offSystem: 0 };
    const page = createReadOnlyPage(
      browser,
      { userAgent: 'AutopilotBot/1.0', settleMs: 200, policy: loopbackOnly },
      log,
    );
    const url = (v: CensusSystem, flag: string) =>
      `${server.applyUrl(v, 'standard')}?challenge=${flag}`;
    const postings = Object.fromEntries(
      SYSTEMS3.map((v) => [
        v,
        [url(v, 'none'), url(v, 'captcha-passive'), url(v, 'captcha-visible')],
      ]),
    ) as Record<CensusSystem, string[]>;
    const report = await runCensus(postings, {
      page,
      policy: loopbackOnly,
      robots: allow,
      limiter: immediate,
      today: '2026-12-26',
    });
    for (const v of SYSTEMS3) {
      expect(report.systems[v], v).toMatchObject({
        sampled: 3,
        forms: 3,
        none: 1,
        passive: 1,
        interactive: 1,
      });
    }
    expect(report.systems.greenhouse.kinds).toEqual({ recaptcha: { passive: 1, interactive: 1 } });
    // Reading never sent anything: the sites saw no submission.
    expect(server.store.list()).toEqual([]);
    expect(log.nonGet).toBe(0);
  });

  it('T-955: counts forms that certify the application and ask about AI use', async () => {
    const page = createReadOnlyPage(browser, {
      userAgent: 'AutopilotBot/1.0',
      settleMs: 50,
      policy: loopbackOnly,
    });
    const report = await runCensus(
      { greenhouse: [`${siteOrigin}/apply`], lever: [], ashby: [] },
      { page, policy: loopbackOnly, robots: allow, limiter: immediate, today: '2026-12-26' },
    );
    expect(report.systems.greenhouse).toMatchObject({
      forms: 1,
      accuracyCertification: 1,
      aiUseCertification: 1,
      anyCertification: 1,
    });
  });

  it('T-958 AC 2: a POST to the application endpoint is blocked at the browser and never arrives', async () => {
    const log = { nonGet: 0, offSystem: 0 };
    const context = await browser.newContext();
    await blockNonGet(context, log);
    const page = await context.newPage();
    const target = server.applyUrl('greenhouse', 'standard');
    await page.goto(target);
    const result = await page.evaluate(
      (u) =>
        fetch(u, { method: 'POST', body: 'x' }).then(
          () => 'sent',
          () => 'blocked',
        ),
      target,
    );
    await context.close();
    expect(result).toBe('blocked');
    expect(log.nonGet).toBe(1);
    expect(server.store.list()).toEqual([]);
  });

  it('T-958 AC 2, T-958 AC 3: a redirect off the system own domains is aborted and counted as failed', async () => {
    hosts.length = 0;
    agents.length = 0;
    cookies.length = 0;
    const log = { nonGet: 0, offSystem: 0 };
    const page = createReadOnlyPage(
      browser,
      { userAgent: 'AutopilotBot/1.0', settleMs: 50, policy: loopbackOnly },
      log,
    );
    const report = await runCensus(
      { greenhouse: [`${siteOrigin}/redirect`], lever: [], ashby: [] },
      { page, policy: loopbackOnly, robots: allow, limiter: immediate, today: '2026-12-26' },
    );
    expect(report.systems.greenhouse).toMatchObject({ sampled: 1, failed: 1, forms: 0 });
    expect(log.offSystem).toBe(1);
    // The first hop was made; the hop to the other host never was.
    expect(hosts).toHaveLength(1);
    expect(hosts[0]).toMatch(/^127\.0\.0\.1:/u);
    // The hop read by the route keeps the census's User-Agent and the fresh profile's empty cookie jar.
    expect(agents).toEqual(['AutopilotBot/1.0']);
    expect(cookies).toEqual(['']);
  });

  it('T-958 AC 5: a live run refuses to start without its flags', async () => {
    expect(await main([])).toBe(2);
    expect(await main(['--urls', 'x.json', '--out', 'y.json'])).toBe(2);
  });
});
