/**
 * AI consent screens (T-924 test 7, docs/design/T-924.md sections 5, 6 and 9): the onboarding step
 * works both ways, the sign-in sheet asks once, Settings withdraws, and a screen that needs AI
 * shows "Turn on AI" instead of an error.
 */
import AxeBuilder from '@axe-core/playwright';
import { AI_CONSENT_VERSION, currentDisclosure } from '@autopilot/contracts';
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

describe('AI consent (T-924)', () => {
  const STEPS = ['titles', 'profile', 'ai_consent', 'resume'] as const;
  const LABEL: Record<(typeof STEPS)[number], string> = {
    titles: 'Pick your titles',
    profile: 'Create your first profile',
    ai_consent: 'Choose how AI is used',
    resume: 'Upload your resume',
  };
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let answer: 'granted' | 'declined' | null = null;
  let answeredAt: string | null = null;
  let puts: unknown[] = [];
  let deletes = 0;
  let limited = false;

  const consentView = () => ({
    version: AI_CONSENT_VERSION,
    disclosure: currentDisclosure(),
    answer,
    answeredVersion: answer === null ? null : AI_CONSENT_VERSION,
    answeredAt,
  });
  const onboarding = () => {
    // Titles and profile are done; the consent step is done once there is an answer.
    const done = (id: (typeof STEPS)[number]) =>
      id === 'titles' || id === 'profile' || (id === 'ai_consent' && answer !== null);
    const current = STEPS.find((s) => !done(s));
    return {
      steps: STEPS.map((id) => ({
        id,
        label: LABEL[id],
        skippable: false,
        status: done(id) ? 'done' : id === current ? 'current' : 'upcoming',
      })),
      currentStep: current ?? null,
      complete: false,
    };
  };

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = (req.url ?? '').split('?')[0];
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        if (url === '/v1/auth/me') {
          send(200, {
            userId: '0190f000-0000-7000-8000-0000000000a1',
            audience: 'web',
            stepUpFresh: false,
            linkPending: false,
            aiAllowed: answer === 'granted',
            aiConsent: { ask: answer === null, answer, version: AI_CONSENT_VERSION },
          });
        } else if (url === '/v1/ai-consent' && req.method === 'GET') {
          send(200, consentView());
        } else if (url === '/v1/ai-consent' && req.method === 'PUT') {
          const body = JSON.parse(raw) as { answer: 'granted' | 'declined'; version: number };
          puts.push(body);
          if (limited) {
            send(429, {
              error: { code: 'rate_limited', message: 'x', traceId: 't', details: [] },
            });
            return;
          }
          if (body.version !== AI_CONSENT_VERSION) {
            send(409, {
              error: { code: 'conflict', message: 'stale_disclosure', traceId: 't', details: [] },
            });
            return;
          }
          answer = body.answer;
          answeredAt = '2026-12-24T12:00:00.000Z';
          send(200, consentView());
        } else if (url === '/v1/ai-consent' && req.method === 'DELETE') {
          deletes += 1;
          answer = 'declined';
          answeredAt = '2026-12-24T12:05:00.000Z';
          send(200, { ...consentView(), stopped: ['Drafts'] });
        } else if (url === '/v1/onboarding') {
          send(200, onboarding());
        } else if (url === '/v1/agents/actions') {
          send(200, { items: [], nextCursor: null });
        } else if (url === '/v1/experience') {
          send(200, {
            items: [],
            otherFacts: [],
            projects: [],
            skills: [],
            latestImportId: null,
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
    answer = null;
    answeredAt = null;
    puts = [];
    deletes = 0;
    limited = false;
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

  it('onboarding step: Allow AI and Not now are equal buttons, and either one finishes the step', async () => {
    for (const choice of ['Allow AI', 'Not now'] as const) {
      answer = null;
      puts = [];
      const context = await signedIn();
      const page = await context.newPage();
      await page.goto(`${webBase}/onboarding`);
      await page.getByRole('heading', { level: 1, name: 'Get started' }).waitFor();
      const allow = page.getByRole('button', { name: 'Allow AI' });
      const decline = page.getByRole('button', { name: 'Not now' });
      await allow.waitFor();
      // Same weight: the same variant and size, and neither is pre-selected.
      expect(await allow.getAttribute('data-variant')).toBe(
        await decline.getAttribute('data-variant'),
      );
      expect(await allow.getAttribute('data-size')).toBe(await decline.getAttribute('data-size'));
      expect(await axe(page)).toEqual([]);
      await page.getByRole('button', { name: choice }).click();
      await page.waitForURL(`${webBase}/onboarding?consent=*`);
      expect(puts).toEqual([
        {
          answer: choice === 'Allow AI' ? 'granted' : 'declined',
          version: AI_CONSENT_VERSION,
          client: 'web',
        },
      ]);
      expect(await page.locator('li[aria-current="step"]').innerText()).toContain(
        'Upload your resume',
      );
      await context.close();
    }
  });

  it('sign-in sheet: asks until there is an answer, then never again, including after Not now', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/`);
    await page.getByRole('heading', { name: 'Choose how AI is used' }).waitFor();
    await page.getByRole('button', { name: 'Not now' }).click();
    await page
      .getByRole('heading', { name: 'Choose how AI is used' })
      .waitFor({ state: 'detached' });
    expect(answer).toBe('declined');
    await page.reload();
    await page.getByRole('heading', { level: 1, name: 'Today' }).waitFor();
    expect(await page.getByRole('heading', { name: 'Choose how AI is used' }).count()).toBe(0);
    await context.close();
  });

  it('Settings shows the answer, turns AI on, and withdrawing deletes the embeddings', async () => {
    answer = 'declined';
    answeredAt = '2026-12-24T11:00:00.000Z';
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/privacy`);
    await page.getByRole('heading', { level: 1, name: 'Privacy and AI' }).waitFor();
    await page.getByText('AI is off').first().waitFor();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Allow AI' }).click();
    await page.getByText('AI is on. Drafts').waitFor();
    await page.getByText('AI is on').first().waitFor();
    await page.getByRole('button', { name: 'Turn AI off' }).click();
    await page.getByText('We deleted your profile embeddings').waitFor();
    expect(deletes).toBe(1);
    expect(answer).toBe('declined');
    await context.close();
  });

  it('a stale disclosure is refused with a plain message and nothing is recorded', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/onboarding`);
    await page.getByRole('button', { name: 'Allow AI' }).waitFor();
    await page.locator('input[name="version"]').evaluate((el: HTMLInputElement) => {
      el.value = '999';
    });
    await page.getByRole('button', { name: 'Allow AI' }).click();
    await page.getByText('The AI details changed while this page was open').waitFor();
    expect(answer).toBeNull();
    await context.close();
  });

  it('a rate limit is a plain failure, not the "details changed" message', async () => {
    limited = true;
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/onboarding`);
    await page.getByRole('button', { name: 'Allow AI' }).click();
    await page.getByText('Something went wrong on our side').first().waitFor();
    expect(await page.getByText('The AI details changed').count()).toBe(0);
    await context.close();
  });

  it('the agents screen says new drafts need AI while it is off, and not once it is on', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/agents`);
    await page.getByTestId('turn-on-ai').waitFor();
    answer = 'granted';
    await page.goto(`${webBase}/agents`);
    await page.getByRole('heading', { level: 1, name: 'Agents' }).waitFor();
    expect(await page.getByTestId('turn-on-ai').count()).toBe(0);
    await context.close();
  });

  it('a screen that needs AI shows "Turn on AI" while it is off, and the real form once it is on', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/experience`);
    await page.getByTestId('turn-on-ai').waitFor();
    expect(await page.getByLabel(/Resume \(PDF or Word/).count()).toBe(0);
    await page.getByRole('link', { name: 'Turn on AI' }).click();
    await page.waitForURL(`${webBase}/settings/privacy`);
    answer = 'granted';
    await page.goto(`${webBase}/experience`);
    await page.getByLabel(/Resume \(PDF or Word/).waitFor();
    expect(await page.getByTestId('turn-on-ai').count()).toBe(0);
    await context.close();
  });
});
