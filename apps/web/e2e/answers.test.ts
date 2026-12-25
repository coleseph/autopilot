/**
 * Answers, self-ID and voice screens (T-722).
 * Moved out of shell.test.ts unchanged (T-720 follow-up); the build and server helpers are in
 * support/harness.ts.
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, settled, startServer, waitFor } from './support/harness.js';

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

describe('answers, self-ID and voice screens (T-722)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000a1';
  const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
  const SECRET_CHOICE_ID = 'woman';
  const SECRET_CHOICE_LABEL = 'Woman';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let selfIdSaved: string[] | null = null;
  let steppedUp = false;
  let stepUpAsked = 0;
  let answerValue = 'Authorized to work in the United States';
  let banned: string[] = ['synergy'];
  const calls: { method: string; url: string; body: unknown }[] = [];

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const body: unknown = raw === '' ? null : JSON.parse(raw);
        calls.push({ method: req.method ?? '', url, body });
        const json = (status: number, v: unknown) => {
          res.statusCode = status;
          res.end(JSON.stringify(v));
        };
        const voice = () => ({
          styleFeatures: null,
          userBannedPhrases: banned,
          globalBannedPhrases: ['passionate about'],
        });
        if (url === '/v1/auth/me') {
          json(200, {
            userId: USER,
            audience: 'web',
            stepUpFresh: false,
            aiAllowed: false,
            aiConsent: { ask: false, answer: 'declined', version: 1 },
            linkPending: false,
          });
        } else if (url.startsWith('/v1/answers?') && req.method === 'GET') {
          json(200, {
            items: [
              {
                intentKey: 'work_authorization',
                label: 'Work authorization',
                answerType: 'text',
                value: answerValue,
                source: 'user',
                confirmedAt: '2026-12-01T10:00:00.000Z',
              },
            ],
            nextCursor: null,
          });
        } else if (url === '/v1/answers/work_authorization' && req.method === 'PUT') {
          answerValue = (body as { value: string }).value;
          json(200, {
            intentKey: 'work_authorization',
            label: 'Work authorization',
            answerType: 'text',
            value: answerValue,
            source: 'user',
            confirmedAt: '2026-12-20T10:00:00.000Z',
          });
        } else if (url === '/v1/answers/first_name' && req.method === 'PUT') {
          json(200, {
            intentKey: 'first_name',
            label: 'First name',
            answerType: 'text',
            value: (body as { value: string }).value,
            source: 'user',
            confirmedAt: '2026-12-20T10:00:00.000Z',
          });
        } else if (url === '/v1/self-id' && req.method === 'GET') {
          json(200, {
            complete: selfIdSaved !== null,
            questions: [
              {
                intentKey: 'eeo_gender',
                label: 'Gender',
                explanation: 'Some employers ask this for equal-opportunity reporting.',
                multi: false,
                required: false,
                options: [
                  { id: SECRET_CHOICE_ID, label: SECRET_CHOICE_LABEL },
                  { id: 'man', label: 'Man' },
                  { id: 'decline', label: 'Decline to answer' },
                ],
                answered: selfIdSaved !== null,
              },
            ],
          });
        } else if (url === '/v1/self-id/eeo_gender' && req.method === 'PUT') {
          selfIdSaved = (body as { choices: string[] }).choices;
          json(200, { intentKey: 'eeo_gender', answered: true });
        } else if (url === '/v1/self-id/eeo_gender' && req.method === 'GET') {
          if (!steppedUp) {
            json(403, {
              error: { code: 'step_up_required', message: 'step up', traceId: 't' },
            });
          } else {
            json(200, { intentKey: 'eeo_gender', choices: selfIdSaved ?? [] });
          }
        } else if (url === '/v1/auth/step-up/challenge') {
          stepUpAsked++;
          json(200, { challengeId: 'chal-1' });
        } else if (url === '/v1/auth/step-up/verify') {
          steppedUp = true;
          json(200, { method: 'totp' });
        } else if (url === '/v1/voice' && req.method === 'GET') {
          json(200, voice());
        } else if (url === '/v1/voice/banned-phrases' && req.method === 'PUT') {
          banned = (body as { phrases: string[] }).phrases;
          json(200, voice());
        } else {
          json(404, {});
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

  const signedIn = () =>
    browser.newContext({
      extraHTTPHeaders: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
    });
  const axe = async (page: Page) =>
    (
      await new AxeBuilder({ page: await settled(page) }).withTags(AXE_TAGS).analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('lists answers, edits one, and passes axe', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/answers`);
    await page.getByLabel('Work authorization').waitFor();
    expect(await page.getByText('You wrote this').count()).toBe(1);
    expect(await axe(page)).toEqual([]);
    await page.getByLabel('Work authorization').fill('Citizen');
    await page.getByRole('button', { name: 'Save Work authorization' }).click();
    await page.getByText('Answer saved.').waitFor();
    expect(answerValue).toBe('Citizen');
    await context.close();
  });

  it('offers the standard questions that have no answer yet, and saves one', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/answers`);
    await page.getByRole('heading', { name: 'Standard questions to answer' }).waitFor();
    await page.getByLabel('First name', { exact: true }).fill('Avery');
    await page.getByRole('button', { name: 'Save First name' }).click();
    await page.getByText('Answer saved.').waitFor();
    expect(calls.at(-1)?.url).toMatch(/^\/v1\/answers\?/);
    expect(calls).toContainEqual({
      method: 'PUT',
      url: '/v1/answers/first_name',
      body: { value: 'Avery' },
    });
    // A legal question starts with no choice made.
    expect(
      await page.getByLabel('Will you now or in the future need visa sponsorship?').inputValue(),
    ).toBe('');
    // Already answered, so it is only in the saved list.
    expect(await page.getByLabel(/legally authorized/).count()).toBe(0);
    await context.close();
  });

  it('self-ID: nothing is pre-selected, a saved answer is masked, the value never reaches a URL', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    const urls: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    await page.goto(`${webBase}/answers/self-id`);
    await page.getByRole('group', { name: 'Gender' }).waitFor();
    expect(await page.locator('input[name="choice"]:checked').count()).toBe(0);
    expect(await page.getByText('Not answered').count()).toBe(1);
    expect(await axe(page)).toEqual([]);
    await page.getByLabel(SECRET_CHOICE_LABEL, { exact: true }).check();
    await page.getByRole('button', { name: 'Save my answer' }).click();
    await page.getByText('Your choice was saved.').waitFor();
    expect(selfIdSaved).toEqual([SECRET_CHOICE_ID]);
    // Saved: the list shows dots only, with nothing pre-selected and the label nowhere checked.
    expect(await page.getByText('••••••').count()).toBe(1);
    expect(await page.locator('input[name="choice"]:checked').count()).toBe(0);
    expect(await axe(page)).toEqual([]);
    for (const u of urls) expect(u).not.toContain(SECRET_CHOICE_ID);
    // Nothing is kept in the browser.
    const stored = await page.evaluate(() =>
      JSON.stringify([
        Object.entries(localStorage),
        Object.entries(sessionStorage),
        document.cookie,
      ]),
    );
    expect(stored).not.toContain(SECRET_CHOICE_ID);
    await context.close();
  });

  it('self-ID: the choice is read only on a tap, after step-up, as a label', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    const urls: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    const reads = () =>
      calls.filter((c) => c.method === 'GET' && c.url === '/v1/self-id/eeo_gender').length;
    const before = reads();
    await page.goto(`${webBase}/answers/self-id`);
    await page.getByRole('link', { name: 'Show my saved choice for Gender' }).click();
    await page.getByRole('button', { name: 'Show my choice' }).waitFor();
    // Opening and reloading the page reads nothing: the choice is fetched by a tap only.
    await page.reload();
    await page.getByRole('button', { name: 'Show my choice' }).waitFor();
    expect(reads()).toBe(before);
    expect(await page.getByText(SECRET_CHOICE_LABEL, { exact: true }).count()).toBe(0);
    expect(await axe(page)).toEqual([]);
    const doc = await context.request.get(`${webBase}/answers/self-id/eeo_gender`);
    expect(doc.headers()['cache-control']).toContain('no-store');
    expect(await doc.text()).not.toContain(SECRET_CHOICE_LABEL);
    // The first tap meets the step-up wall and moves to the code box.
    await page.getByRole('button', { name: 'Show my choice' }).click();
    await page.getByText('Showing a saved answer needs a recent check').waitFor();
    expect(reads()).toBe(before + 1);
    expect(await page.getByText(SECRET_CHOICE_LABEL, { exact: true }).count()).toBe(0);
    await page.getByRole('button', { name: 'Check it is me' }).click();
    await page.getByLabel('Code from your authenticator app').fill('123456');
    expect(stepUpAsked).toBe(1);
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Confirm code' }).click();
    // Verifying the code reads nothing either; the next tap does.
    await page.getByRole('button', { name: 'Show my choice' }).waitFor();
    expect(reads()).toBe(before + 1);
    await page.getByRole('button', { name: 'Show my choice' }).click();
    await page.getByText(SECRET_CHOICE_LABEL, { exact: true }).waitFor();
    expect(reads()).toBe(before + 2);
    expect(await page.content()).not.toContain(`"${SECRET_CHOICE_ID}"`);
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Hide' }).click();
    expect(await page.getByText(SECRET_CHOICE_LABEL, { exact: true }).count()).toBe(0);
    for (const u of urls) expect(u).not.toContain(SECRET_CHOICE_ID);
    expect(page.url()).toBe(`${webBase}/answers/self-id/eeo_gender`);
    await context.close();
  });

  it('voice: shows banned phrases, saves a new list, and passes axe', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/answers/voice`);
    await page.getByLabel('One phrase per line').waitFor();
    expect(await page.getByLabel('One phrase per line').inputValue()).toBe('synergy');
    expect(await page.getByText('passionate about').count()).toBeGreaterThan(0);
    expect(await axe(page)).toEqual([]);
    await page.getByLabel('One phrase per line').fill('synergy\nleverage\nSynergy');
    await page.getByRole('button', { name: 'Save phrases' }).click();
    await page.getByText('Banned phrases saved.').waitFor();
    expect(banned).toEqual(['synergy', 'leverage']);
    await context.close();
  });
});
