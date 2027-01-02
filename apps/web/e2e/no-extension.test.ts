/**
 * T-759 AC 10: from sign-up to the first send, no step requires the extension. A new person
 * finishes onboarding without installing anything (the extension step is the real one from
 * `@autopilot/core`, and it can be skipped), and the first application, sent by the cloud runner,
 * shows as sent. Along the whole way the web app never calls an extension route, never opens the
 * pairing page and never tells the person to use the extension.
 *
 * The API is a fake that serves the real onboarding steps and one application. Nothing here sends
 * anything: the "send" is a row the fake already holds.
 */
import { STEP_SPECS } from '@autopilot/core';
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, settled, startServer, waitFor } from './support/harness.js';

const APP = '0190f000-0000-7000-8000-0000000000c1';
/** Words that would send a person to the extension. */
const NEEDS_EXTENSION =
  /open in (the )?extension|open autopilot in chrome|install the extension to/iu;

let browser: Browser;
let api: Server;
let web: ChildProcess;
let webBase = '';
const done = new Map<string, 'done' | 'skipped'>();
const calls: string[] = [];

const onboarding = () => {
  const current = STEP_SPECS.find((s) => !done.has(s.id));
  return {
    steps: STEP_SPECS.map((s) => ({
      id: s.id,
      label: s.label,
      skippable: s.skippable,
      status: done.get(s.id) ?? (s === current ? 'current' : 'upcoming'),
    })),
    currentStep: current?.id ?? null,
    complete: current === undefined,
  };
};

/** The first application: placed in the Auto lane and sent by the runner, with nobody pressing. */
const item = {
  id: APP,
  title: 'Backend Engineer',
  company: 'Example Co',
  profile: 'Backend',
  state: 'submitted',
  lane: 'auto',
  updatedAt: '2027-01-01T10:05:00.000Z',
  strength: 88,
  ready: false,
};
const detail = {
  ...item,
  strengthParts: [{ key: 'requirementCoverage', score: 88 }],
  timeline: [
    { at: '2027-01-01T10:00:00.000Z', fromState: null, toState: 'queued', actor: 'system' },
    {
      at: '2027-01-01T10:03:00.000Z',
      fromState: 'drafted',
      toState: 'auto_ready',
      actor: 'system',
    },
    {
      at: '2027-01-01T10:04:00.000Z',
      fromState: 'auto_ready',
      toState: 'submitting',
      actor: 'system',
    },
    {
      at: '2027-01-01T10:05:00.000Z',
      fromState: 'submitting',
      toState: 'submitted',
      actor: 'system',
    },
  ],
  postingUnderReview: false,
  emails: [],
};

beforeAll(async () => {
  browser = await chromium.launch();
  api = createHttpServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    const url = req.url ?? '';
    const path = url.split('?')[0] ?? '';
    calls.push(`${req.method ?? ''} ${path}`);
    const send = (status: number, v: unknown) => {
      res.statusCode = status;
      res.end(JSON.stringify(v));
    };
    const step = /^\/v1\/onboarding\/steps\/([a-z_]+)$/u.exec(path)?.[1];
    if (path === '/v1/auth/me') {
      send(200, {
        userId: '0190f000-0000-7000-8000-0000000000a1',
        audience: 'web',
        stepUpFresh: false,
        aiAllowed: false,
        aiConsent: { ask: false, answer: 'declined', version: 1 },
        linkPending: false,
      });
    } else if (path === '/v1/onboarding') {
      send(200, onboarding());
    } else if (step !== undefined && req.method === 'POST') {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        done.set(step, (JSON.parse(raw) as { outcome: 'done' | 'skipped' }).outcome);
        send(200, onboarding());
      });
    } else if (path === '/v1/applications/ready') {
      send(200, { items: [] });
    } else if (path === '/v1/applications') {
      send(200, { items: [item], nextCursor: null, total: 1 });
    } else if (path === `/v1/applications/${APP}`) {
      send(200, detail);
    } else {
      send(404, { error: { code: 'not_found', message: 'x', traceId: 't', details: [] } });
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

afterAll(async () => {
  await browser.close();
  web.kill();
  api.close();
});

describe('the first send with nothing installed (T-759)', () => {
  it('T-759 AC 10: from sign-up to the first send, no step requires the extension', async () => {
    // A new account: everything before the extension step is finished, and that step is next.
    const extension = STEP_SPECS.findIndex((s) => s.id === 'extension');
    expect(extension).toBeGreaterThan(0);
    for (const s of STEP_SPECS.slice(0, extension)) done.set(s.id, 'done');

    const context = await browser.newContext({
      extraHTTPHeaders: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
    });
    const page = await context.newPage();
    const visited: string[] = [];
    const seen: string[] = [];
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) visited.push(new URL(f.url()).pathname);
    });
    const look = async () => {
      await settled(page);
      seen.push(await page.locator('main').innerText());
    };

    // Onboarding: the extension step can be left out, and onboarding still finishes.
    await page.goto(`${webBase}/onboarding`);
    await page
      .getByRole('heading', { level: 1, name: 'Get started' })
      .waitFor({ timeout: 10_000 })
      .catch(async () => {
        throw new Error(
          `no onboarding page at ${page.url()}: ${await page.locator('body').innerText()}`,
        );
      });
    expect(await page.locator('li[aria-current="step"]').innerText()).toContain(
      'Install the extension',
    );
    await page.getByRole('button', { name: 'Skip for now' }).click();
    await page
      .locator('li[aria-current="step"]')
      .filter({ hasText: 'Your first matches' })
      .waitFor();
    await look();
    await page.getByRole('button', { name: 'I have finished this step' }).click();
    await page.waitForURL(`${webBase}/`);
    expect(done.get('extension')).toBe('skipped');
    expect(onboarding().complete).toBe(true);

    // The first application was sent by the runner: it shows as sent, by Autopilot.
    await page.goto(`${webBase}/applications?view=table`);
    await page.locator('table').waitFor();
    await look();
    expect(await page.locator('tbody tr').count()).toBe(1);
    expect(await page.locator('tbody').innerText()).toContain('Submitted');
    expect(
      await page.getByRole('heading', { name: 'Ready to submit on your computer' }).count(),
    ).toBe(0);
    await page.goto(`${webBase}/applications/${APP}`);
    await page.getByRole('heading', { name: 'Timeline' }).waitFor();
    await look();
    const main = await page.locator('main').innerText();
    expect(main).toContain('Submitted');
    expect(main).toMatch(/Moved to submitted \(Autopilot\)|Moved to submitted.*Autopilot/su);
    expect(main).not.toContain('(You)');

    // Nothing on the way needed the extension.
    expect(visited.filter((p) => p.startsWith('/extension'))).toEqual([]);
    expect(calls.filter((c) => c.includes('/v1/extension'))).toEqual([]);
    for (const text of seen) expect(text).not.toMatch(NEEDS_EXTENSION);
    await context.close();
  });
});
