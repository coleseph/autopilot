/**
 * Onboarding stepper (T-720).
 * Moved out of shell.test.ts unchanged (T-720 follow-up); the build and server helpers are in
 * support/harness.ts.
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { freePort, settled, startServer, waitFor } from './support/harness.js';

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

describe('onboarding stepper (T-720)', () => {
  const STEPS = [
    { id: 'autonomy', label: 'Choose your titles', skippable: false },
    { id: 'standard_questions', label: 'Create your profile', skippable: false },
    { id: 'title_pack', label: 'Role questions', skippable: true },
  ] as const;
  const PROFILE = {
    id: '0190f000-0000-7000-8000-0000000000b1',
    name: 'Main',
    isDefault: true,
    autonomy: null,
    dailyCap: null,
    weeklyCap: null,
    fitThreshold: null,
    contactEmailOverride: null,
    archivedAt: null,
    createdAt: '2027-01-01T00:00:00.000Z',
    titles: [],
    resumeVariants: [],
  };
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let done = new Map<string, 'done' | 'skipped'>();
  let refuse = false;
  const view = () => {
    const current = STEPS.find((s) => !done.has(s.id));
    return {
      steps: STEPS.map((s) => ({
        ...s,
        status: done.get(s.id) ?? (s === current ? 'current' : 'upcoming'),
      })),
      currentStep: current?.id ?? null,
      complete: current === undefined,
    };
  };

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      const step = /^\/v1\/onboarding\/steps\/([a-z_]+)$/.exec(url)?.[1];
      if (url === '/v1/auth/me') {
        send(200, {
          userId: '0190f000-0000-7000-8000-0000000000a1',
          audience: 'web',
          stepUpFresh: false,
          aiAllowed: false,
          aiConsent: { ask: false, answer: 'declined', version: 1 },
          linkPending: false,
        });
      } else if (url === '/v1/onboarding') {
        send(200, view());
      } else if (url.startsWith('/v1/profiles') && req.method === 'GET') {
        send(200, { items: [PROFILE] });
      } else if (url === `/v1/profiles/${PROFILE.id}` && req.method === 'PATCH') {
        // The server ticks the pace step once a pace is saved (T-853 part 4).
        done.set('autonomy', 'done');
        send(200, { ...PROFILE, autonomy: 'one_tap' });
      } else if (step !== undefined && req.method === 'POST') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          if (refuse) {
            send(400, {
              error: { code: 'invalid_request', message: 'x', traceId: 't', details: [] },
            });
            return;
          }
          const outcome = (JSON.parse(raw) as { outcome: 'done' | 'skipped' }).outcome;
          if (STEPS.some((x) => x.id === step)) done.set(step, outcome);
          send(200, view());
        });
      } else {
        send(404, {});
      }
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
    done = new Map();
    refuse = false;
  });

  const signedIn = () =>
    browser.newContext({
      extraHTTPHeaders: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
    });
  const axe = async (page: Page) => {
    await page.waitForFunction(() => document.title.trim().length > 0);
    return (
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);
  };

  it('records a step in place, moves to the next one and keeps the page, with no axe violations', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/onboarding`);
    await page.getByRole('heading', { level: 1, name: 'Get started' }).waitFor();
    expect(await page.getByRole('button', { name: 'Skip for now' }).count()).toBe(0);
    expect(await axe(page)).toEqual([]);

    expect(await page.getByRole('button', { name: 'I have finished this step' }).count()).toBe(0);
    await page.getByRole('button', { name: 'We prepare each one, you approve it' }).click();
    await page.getByRole('status').filter({ hasText: '1 of 3 steps finished.' }).waitFor();
    expect(page.url()).toBe(`${webBase}/onboarding`);
    expect(await page.locator('li[aria-current="step"]').innerText()).toContain(
      'Create your profile',
    );
    expect(Object.fromEntries(done)).toEqual({ autonomy: 'done' });
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('skips a skippable step, and shows the refusal beside the step without leaving the page', async () => {
    done = new Map([
      ['autonomy', 'done'],
      ['standard_questions', 'done'],
    ]);
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/onboarding`);
    await page.getByRole('heading', { level: 1, name: 'Get started' }).waitFor();
    refuse = true;
    await page.getByRole('button', { name: 'Skip for now' }).click();
    await page
      .getByText('That step cannot be completed yet. Finish the work for it first, then confirm.')
      .first()
      .waitFor();
    expect(page.url()).toBe(`${webBase}/onboarding`);
    expect(await axe(page)).toEqual([]);
    refuse = false;
    await page.getByRole('button', { name: 'Skip for now' }).click();
    await page.waitForURL(`${webBase}/`);
    expect(done.get('title_pack')).toBe('skipped');
    await context.close();
  });
});
