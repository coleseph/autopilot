/**
 * The start of onboarding (T-853 D3): titles and place on one card, then the first jobs on the same
 * page, before any upload. The fake API keeps the server's rules: a step is recorded only in order,
 * and only once its data is there.
 */
import AxeBuilder from '@axe-core/playwright';
import { AI_CONSENT_VERSION, currentDisclosure } from '@autopilot/contracts';
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { freePort, settled, startServer, waitFor } from './support/harness.js';

const id = (n: number) => `0190f000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const PROFILE = id(1);
const TITLE = id(2);
const STEPS = [
  ['titles', 'Pick your titles'],
  ['profile', 'Create your first profile'],
  ['targets', 'Set your targets'],
  ['ai_consent', 'Choose how AI is used'],
  ['resume', 'Upload your resume'],
  ['fact_review', 'Review your experience'],
  ['first_results', 'Your first matches'],
] as const;

const job = (n: number) => ({
  matchId: id(n + 10),
  jobId: id(n + 40),
  title: `Support engineer ${String(n)}`,
  company: `Company ${String(n)}`,
  companyConfirmed: true,
  location: 'Denver, CO',
  workStyle: 'remote',
  pay: null,
  workType: null,
  url: `https://jobs.example.test/${String(n)}`,
  reason: 'Matches your title.',
  gap: null,
  savedAt: null,
  ageDays: 1,
  fit: 90 - n,
  strength: { score: 60, factors: { fit: 1, materials: 0, timing: 1, warmPath: 0 } },
  lane: 'one_tap',
  laneReasons: [],
  ghostScore: null,
  ghostReasons: [],
  knockouts: [],
  formState: 'ready',
});

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

describe('onboarding start (T-853)', () => {
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let done = new Set<string>();
  let hasProfile = false;
  let titles: string[] = [];
  let prefs: unknown = null;
  const calls: string[] = [];

  const view = () => {
    const current = STEPS.find(([s]) => !done.has(s))?.[0] ?? null;
    return {
      steps: STEPS.map(([s, label]) => ({
        id: s,
        label,
        skippable: false,
        status: done.has(s) ? 'done' : s === current ? 'current' : 'upcoming',
      })),
      currentStep: current,
      complete: false,
    };
  };
  const profile = () => ({
    id: PROFILE,
    name: 'Support engineer',
    isDefault: true,
    autonomy: null,
    dailyCap: null,
    weeklyCap: null,
    fitThreshold: null,
    contactEmailOverride: null,
    archivedAt: null,
    createdAt: '2027-01-01T00:00:00.000Z',
    titles: titles.map((titleId) => ({
      titleId,
      title: 'Support engineer',
      seniorityLevelId: null,
      priority: null,
    })),
    resumeVariants: [],
  });
  const ready: Record<string, () => boolean> = {
    titles: () => titles.length > 0,
    profile: () => hasProfile,
    targets: () => prefs !== null,
  };

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = new URL(req.url ?? '', 'http://api');
      const path = url.pathname;
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        calls.push(`${req.method ?? ''} ${path}`);
        const step = /^\/v1\/onboarding\/steps\/([a-z_]+)$/.exec(path)?.[1];
        if (path === '/v1/auth/me') {
          send(200, {
            userId: id(99),
            audience: 'web',
            stepUpFresh: false,
            aiAllowed: false,
            aiConsent: { ask: true, answer: null, version: AI_CONSENT_VERSION },
            linkPending: false,
          });
        } else if (path === '/v1/onboarding') {
          send(200, view());
        } else if (step !== undefined && req.method === 'POST') {
          const current = view().currentStep;
          if (step !== current || ready[step]?.() === false) {
            send(409, {
              error: {
                code: 'conflict',
                message: 'x',
                traceId: 't',
                details: [{ path: 'step', code: 'precondition_unmet' }],
              },
            });
            return;
          }
          done.add(step);
          send(200, view());
        } else if (path === '/v1/catalog/titles') {
          send(200, {
            hits: [
              {
                id: TITLE,
                title: 'Support engineer',
                familyName: 'Customer support',
                onetCode: null,
                seniority: null,
                attribution: null,
              },
            ],
            attributions: [],
          });
        } else if (path === '/v1/profiles' && req.method === 'GET') {
          send(200, { items: hasProfile ? [profile()] : [] });
        } else if (path === '/v1/profiles' && req.method === 'POST') {
          hasProfile = true;
          send(201, profile());
        } else if (path === `/v1/profiles/${PROFILE}/titles` && req.method === 'PUT') {
          titles = (JSON.parse(raw) as { titles: { titleId: string }[] }).titles.map(
            (t) => t.titleId,
          );
          send(200, profile());
        } else if (path === `/v1/profiles/${PROFILE}/preferences`) {
          if (req.method === 'PUT') prefs = JSON.parse(raw);
          send(200, {
            profileId: PROFILE,
            compFloor: null,
            compTarget: null,
            compCurrency: 'USD',
            compBasis: 'base',
            locations: [],
            workModes: ['remote'],
            workTypes: [],
            relocationOk: null,
            companySizes: [],
            industries: [],
            excludedCompanies: [],
            unresolvedCompanyNames: [],
            visaSponsorshipNeeded: null,
            startDate: null,
          });
        } else if (path === `/v1/profiles/${PROFILE}/queue`) {
          const items = done.has('targets') ? Array.from({ length: 12 }, (_, n) => job(n)) : [];
          send(200, { items, remaining: { day: 5, week: 20 }, held: [] });
        } else if (path === '/v1/ai-consent' && req.method === 'GET') {
          send(200, {
            version: AI_CONSENT_VERSION,
            disclosure: currentDisclosure(),
            answer: null,
            answeredVersion: null,
            answeredAt: null,
          });
        } else {
          send(404, {});
        }
      });
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    const apiPort = (api.address() as { port: number }).port;
    const port = await freePort();
    webBase = `http://127.0.0.1:${String(port)}`;
    web = startServer(port, {
      API_INTERNAL_ORIGIN: `http://127.0.0.1:${String(apiPort)}`,
      AUTOPILOT_ENV: 'test',
    });
    await waitFor(webBase);
  });
  afterAll(() => {
    web.kill();
    api.close();
  });
  beforeEach(() => {
    done = new Set();
    hasProfile = false;
    titles = [];
    prefs = null;
    calls.length = 0;
  });

  const signedIn = () =>
    browser.newContext({
      extraHTTPHeaders: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
    });
  const axe = async (page: Page) =>
    (
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('T-853 AC 1: after titles and a place the page shows at least 10 real matching jobs, before any upload', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/onboarding`);
    await page.getByRole('status').filter({ hasText: 'Step 1 of 6' }).waitFor();
    await page.getByText('We look for jobs with these titles').waitFor();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('searchbox', { name: 'Job title' }).fill('support');
    await page.getByRole('button', { name: 'Search' }).click();
    await page.getByLabel(/Support engineer/).check();
    await page.getByLabel('City or state').fill('Denver, CO');
    await page.getByLabel('Remote').check();
    await page.getByRole('button', { name: 'Show me jobs' }).click();
    await page.getByRole('heading', { name: 'Jobs that fit you' }).waitFor();
    const cards = page.locator('#first-jobs li');
    expect(await cards.count()).toBeGreaterThanOrEqual(10);
    expect(await cards.first().innerText()).toContain('Support engineer 0 at Company 0');
    // In the order the server wants them, each after its data; nothing was uploaded.
    expect(calls.filter((c) => c.startsWith('POST /v1/onboarding/steps/'))).toEqual([
      'POST /v1/onboarding/steps/titles',
      'POST /v1/onboarding/steps/profile',
      'POST /v1/onboarding/steps/targets',
    ]);
    expect(calls.some((c) => c.includes('/files') || c.includes('/imports'))).toBe(false);
    expect(prefs).toMatchObject({ locations: [{ text: 'Denver, CO' }], workModes: ['remote'] });
    // The place went in the body, never in the address.
    expect(page.url()).not.toContain('Denver');
    // Next is the AI question, with the jobs still below it.
    expect(await page.locator('li[aria-current="step"] h2').first().innerText()).toContain(
      'Choose how AI is used',
    );
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('after a claim without a place asks only for the place, with no title search', async () => {
    done = new Set(['titles', 'profile']);
    hasProfile = true;
    titles = [TITLE];
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/onboarding`);
    await page.getByLabel('City or state').fill('Denver, CO');
    expect(await page.getByRole('searchbox', { name: 'Job title' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Show me jobs' }).click();
    await page.getByRole('heading', { name: 'Jobs that fit you' }).waitFor();
    expect(calls.filter((c) => c.startsWith('POST /v1/onboarding/steps/'))).toEqual([
      'POST /v1/onboarding/steps/targets',
    ]);
    expect(calls).not.toContain(`PUT /v1/profiles/${PROFILE}/titles`);
    await context.close();
  });

  it('says what is missing when no title is chosen, and records nothing', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/onboarding?tq=support`);
    await page.getByLabel('Remote').check();
    await page.getByRole('button', { name: 'Show me jobs' }).click();
    await page.getByRole('alert').filter({ hasText: 'Choose at least one title' }).waitFor();
    expect(done.size).toBe(0);
    expect(calls.some((c) => c.startsWith('POST /v1/profiles'))).toBe(false);
    await context.close();
  });
});
