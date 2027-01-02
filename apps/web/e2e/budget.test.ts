/**
 * Web performance budgets (T-813, F-34): first-load JavaScript and the largest chunk per route
 * group (read from the production build), API calls per server render (counted at a stub API), and
 * a throttled-phone timing of Today, Review and Applications. The budgets live in
 * `perf-budgets.json`: today's values plus 10%, raised only with a reason in the file.
 */
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { FIXTURE_APPLICATION_ID } from '../src/review/fixture.js';
import { PHONE_CONTEXT } from './phone-checks.js';
import {
  chunksOf,
  limitProblems,
  measureRoute,
  overBudget,
  type BudgetFile,
} from './support/budget.js';
import { freePort, startDefaultServer, startServer, waitFor } from './support/harness.js';

const CWD = fileURLToPath(new URL('..', import.meta.url));
const budgets = JSON.parse(readFileSync(join(CWD, 'perf-budgets.json'), 'utf8')) as BudgetFile;
const GROUPS = Object.entries(budgets.groups);
/** The landing page's first answer: a visitor with nothing said yet (T-867). */
const START_EMPTY = {
  state: { v: 1, facts: {}, asked: [], skipped: [], declined: [] },
  count: { is: 'not_counted' },
  jobs: { is: 'not_counted' },
  rulesOnly: true,
  choice: null,
  lines: [],
  next: null,
  panel: [],
  payCheck: null,
};
const dist = (): string => join(CWD, inject('webE2eDist'));

describe('the budget file', () => {
  it.each(GROUPS)('T-813 AC 2: %s: limits are within 10% of the baseline or say why', (name, g) => {
    expect(limitProblems(name, g)).toEqual([]);
  });

  it('T-813 AC 2: refuses a raised limit without a reason (self-test)', () => {
    const g = budgets.groups.today;
    if (!g) throw new Error('no today group');
    const raised = {
      ...g,
      limits: { ...g.limits, firstLoadJsBytes: g.baseline.firstLoadJsBytes * 2 },
    };
    expect(limitProblems('today', raised)).toHaveLength(1);
    const reasoned = {
      ...raised,
      raises: [
        {
          metric: 'firstLoadJsBytes' as const,
          limit: raised.limits.firstLoadJsBytes,
          reason: 'Adds the rich-text editor to Today (T-999)',
        },
      ],
    };
    expect(limitProblems('today', reasoned)).toEqual([]);
  });
});

describe('JavaScript per route group (production build)', () => {
  it.each(GROUPS)('%s stays inside its JavaScript budget', (name, g) => {
    const m = measureRoute(dist(), g.pages);
    expect(overBudget(name, { ...g.limits, ...m }, g.limits)).toEqual([]);
  });

  it('T-813 AC 1: a planted import over the budget fails the check (self-test)', () => {
    const g = budgets.groups.today;
    if (!g) throw new Error('no today group');
    const src = dist();
    const tmp = mkdtempSync(join(tmpdir(), 'budget-'));
    try {
      // A copy of the build with one extra chunk of incompressible code that Today's page now loads.
      const copy = (rel: string): void => {
        mkdirSync(dirname(join(tmp, rel)), { recursive: true });
        copyFileSync(join(src, rel), join(tmp, rel));
      };
      copy('build-manifest.json');
      for (const page of g.pages) {
        const rel = join(
          'server',
          'app',
          page.replace(/^\//, '').replace(/\/page$/, ''),
          'page_client-reference-manifest.js',
        );
        copy(rel);
        for (const c of chunksOf(src, page)) copy(decodeURIComponent(c));
        const file = join(tmp, rel);
        writeFileSync(
          file,
          readFileSync(file, 'utf8').replace(
            /("clientModules":\{.*?"chunks":\[)/s,
            '$1"static/chunks/planted.js",',
          ),
        );
      }
      mkdirSync(join(tmp, 'static', 'chunks'), { recursive: true });
      writeFileSync(
        join(tmp, 'static', 'chunks', 'planted.js'),
        randomBytes(g.limits.firstLoadJsBytes),
      );
      const planted = measureRoute(tmp, g.pages);
      expect(planted.firstLoadJsBytes).toBeGreaterThan(g.limits.firstLoadJsBytes);
      expect(overBudget('today', { ...g.limits, ...planted }, g.limits).join('\n')).toContain(
        'today.firstLoadJsBytes',
      );
      // And the unplanted build is inside the budget, so the failure is the plant.
      expect(measureRoute(src, g.pages).firstLoadJsBytes).toBeLessThanOrEqual(
        g.limits.firstLoadJsBytes,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('API calls per server render', () => {
  let api: Server;
  let web: ReturnType<typeof startServer>;
  let base = '';
  let seen: string[] = [];

  beforeAll(async () => {
    api = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      seen.push(`${req.method ?? 'GET'} ${path}`);
      res.setHeader('content-type', 'application/json');
      res.end(
        path === '/v1/auth/me'
          ? JSON.stringify({ audience: 'web', userId: 'budget-user', linkPending: false })
          : path === '/v1/start'
            ? JSON.stringify(START_EMPTY)
            : JSON.stringify({ items: [], nextCursor: null }),
      );
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    const addr = api.address();
    const apiPort = typeof addr === 'object' && addr ? addr.port : 0;
    const port = await freePort();
    base = `http://127.0.0.1:${String(port)}`;
    web = startServer(port, {
      AUTOPILOT_ENV: 'test',
      API_INTERNAL_ORIGIN: `http://127.0.0.1:${String(apiPort)}`,
    });
    await waitFor(base);
  }, 120_000);

  afterAll(() => {
    web.kill();
    api.close();
  });

  it.each(GROUPS)('T-813 AC 3: %s renders within its API call budget', async (name, g) => {
    seen = [];
    const res = await fetch(base + g.url.replace('{applicationId}', FIXTURE_APPLICATION_ID), {
      headers: { cookie: '__Host-ap_session=budget' },
    });
    await res.text();
    expect(res.status, seen.join(', ')).toBeLessThan(400);
    expect(
      overBudget(name, { ...g.limits, serverApiCalls: seen.length }, g.limits),
      seen.join(', '),
    ).toEqual([]);
  });
});

describe('a throttled phone (timing)', () => {
  let browser: Browser;
  let server: ReturnType<typeof startServer>;
  let base = '';

  beforeAll(async () => {
    ({ server, base } = await startDefaultServer());
    browser = await chromium.launch();
  }, 120_000);

  afterAll(async () => {
    await browser.close();
    server.kill();
  });

  const PAGES: readonly [string, string][] = [
    ['today', '/'],
    ['review', `/review/${FIXTURE_APPLICATION_ID}`],
    ['applications', '/applications'],
  ];

  /** Load time of one page on a slow-4G, 4x slower-CPU phone, in milliseconds. */
  async function load(path: string): Promise<number> {
    const ctx = await browser.newContext(PHONE_CONTEXT);
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.goto(base + path, { waitUntil: 'load' });
    await page.locator('h1').waitFor();
    const ms = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
      return nav.loadEventEnd;
    });
    await ctx.close();
    return ms;
  }

  it.each(PAGES)(
    '%s loads within its budget',
    async (name, path) => {
      const runs: number[] = [];
      for (let i = 0; i < 3; i++) runs.push(await load(path));
      const median = runs.sort((a, b) => a - b)[1] ?? Infinity;
      const budget = budgets.timing.pages[name];
      expect(budget, `no timing budget for ${name}`).toBeDefined();
      expect(
        median,
        `${name} runs: ${runs.join(', ')} ms (${budgets.timing.profile})`,
      ).toBeLessThanOrEqual(budget ?? 0);
    },
    120_000,
  );
});
