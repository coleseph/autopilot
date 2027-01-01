/**
 * Send approval screens (T-955 test 8, docs/design/T-955.md sections 7 and 9): the onboarding step
 * offers two equal choices, granting and widening need a step-up, narrowing and stopping do not, and
 * an outdated approval asks again. The API is a fake that follows the real routes' rules.
 */
import AxeBuilder from '@axe-core/playwright';
import {
  currentSendApprovalText,
  SEND_APPROVAL_VERSION,
  type SendApprovalView,
  type SendScope,
} from '@autopilot/contracts';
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

const P1 = '0190f000-0000-7000-8000-0000000000b1';
const P2 = '0190f000-0000-7000-8000-0000000000b2';
const profile = (id: string, name: string) => ({
  id,
  name,
  isDefault: id === P1,
  autonomy: null,
  dailyCap: null,
  weeklyCap: null,
  fitThreshold: null,
  contactEmailOverride: null,
  archivedAt: null,
  createdAt: '2026-12-20T00:00:00.000Z',
  titles: [],
  resumeVariants: [],
});

describe('Send approval (T-955)', () => {
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let approval: SendApprovalView['approval'] = null;
  let version = SEND_APPROVAL_VERSION;
  let stepped = false;
  let onboardingDone = false;
  let calls: string[] = [];
  let bodies: unknown[] = [];

  const stored = (): SendApprovalView['approval'] => approval;
  const view = (): SendApprovalView => ({
    version,
    text: currentSendApprovalText(),
    approval,
    ask: approval === null || approval.textVersion < version,
  });
  const onboarding = () => {
    const ids = ['autonomy', 'send_approval', 'inbox'] as const;
    const label = {
      autonomy: 'Autonomy and pace',
      send_approval: 'How should we send applications?',
      inbox: 'Connect your inbox',
    };
    const current = onboardingDone ? 'inbox' : 'send_approval';
    return {
      steps: ids.map((id) => ({
        id,
        label: label[id],
        skippable: id === 'inbox',
        status:
          id === 'autonomy' || (id === 'send_approval' && onboardingDone)
            ? 'done'
            : id === current
              ? 'current'
              : 'upcoming',
      })),
      currentStep: current,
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
      const hasStepUp = (req.headers.cookie ?? '').includes('__Host-ap_stepup=ok');
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        calls.push(`${req.method ?? ''} ${url ?? ''}`);
        const body = raw === '' ? undefined : (JSON.parse(raw) as Record<string, unknown>);
        if (body !== undefined) bodies.push(body);
        if (url === '/v1/auth/me') {
          send(200, {
            userId: '0190f000-0000-7000-8000-0000000000a1',
            audience: 'web',
            stepUpFresh: false,
            linkPending: false,
            aiAllowed: false,
            aiConsent: { ask: false, answer: 'declined', version: 1 },
          });
        } else if (url === '/v1/send-approval' && req.method === 'GET') {
          send(200, view());
        } else if (url === '/v1/send-approval' && req.method === 'PUT') {
          if (!hasStepUp) {
            send(403, {
              error: { code: 'step_up_required', message: 'x', traceId: 't', details: [] },
            });
            return;
          }
          if (body?.['version'] !== version) {
            send(409, { error: { code: 'conflict', message: 'stale_text', traceId: 't' } });
            return;
          }
          const now = '2026-12-26T10:00:00.000Z';
          approval = {
            status: 'active',
            textVersion: version,
            scope: body['scope'] as SendScope,
            grantedAt: now,
            changedAt: now,
            withdrawnAt: null,
          };
          send(200, view());
        } else if (url === '/v1/send-approval' && req.method === 'PATCH') {
          if (approval === null || approval.status !== 'active') {
            send(404, { error: { code: 'not_found', message: 'x', traceId: 't' } });
            return;
          }
          approval = { ...approval, scope: body?.['scope'] as SendScope };
          send(200, view());
        } else if (url === '/v1/send-approval' && req.method === 'DELETE') {
          if (approval === null || approval.status !== 'active') {
            send(404, { error: { code: 'not_found', message: 'x', traceId: 't' } });
            return;
          }
          approval = { ...approval, status: 'withdrawn', withdrawnAt: '2026-12-26T11:00:00.000Z' };
          send(200, { withdrawnAt: '2026-12-26T11:00:00.000Z', alreadySending: 0 });
        } else if (url === '/v1/current-employer' && req.method === 'GET') {
          // T-998: sending is only turned on after the person has said who they work for.
          send(200, { answered: true, none: true, employers: [] });
        } else if (url === '/v1/profiles') {
          send(200, { items: [profile(P1, 'Staff engineer'), profile(P2, 'Engineering manager')] });
        } else if (url === '/v1/onboarding') {
          send(200, onboarding());
        } else if (url === '/v1/onboarding/steps/send_approval' && req.method === 'POST') {
          onboardingDone = true;
          send(200, onboarding());
        } else if (url === '/v1/auth/step-up/challenge' && req.method === 'POST') {
          send(200, { challengeId: 'challenge-1' });
        } else if (url === '/v1/auth/step-up/verify' && req.method === 'POST') {
          stepped = true;
          res.setHeader('set-cookie', '__Host-ap_stepup=ok; Path=/; Secure; HttpOnly; Max-Age=300');
          send(200, { method: 'totp' });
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
    approval = null;
    version = SEND_APPROVAL_VERSION;
    stepped = false;
    onboardingDone = false;
    calls = [];
    bodies = [];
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
  const confirmIt = async (page: Page) => {
    await page.getByRole('heading', { name: 'Confirm it is you' }).waitFor();
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.getByLabel(/Code from your authenticator app/).fill('123456');
    await page.getByRole('button', { name: 'Confirm and save' }).click();
  };
  const grantedApproval = (
    over: Partial<SendScope> = {},
  ): NonNullable<SendApprovalView['approval']> => ({
    status: 'active',
    textVersion: SEND_APPROVAL_VERSION,
    scope: {
      profileIds: [P1],
      dailyLimit: 5,
      minFit: 60,
      excludedCompanyIds: [],
      answerGroups: ['contact', 'history'],
      ...over,
    },
    grantedAt: '2026-12-25T10:00:00.000Z',
    changedAt: '2026-12-25T10:00:00.000Z',
    withdrawnAt: null,
  });

  it('onboarding offers two equal choices, neither chosen, and "Show me each one first" is no approval (T-955 AC 1)', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/onboarding`);
    await page.getByRole('heading', { name: 'How should we send applications?' }).waitFor();
    const text = currentSendApprovalText();
    await page.getByText(text.intro).waitFor();
    await page.getByText(text.stopping).waitFor();
    // The scope form is the first choice; the second is a button of the same weight.
    const turnOn = page.getByRole('button', { name: 'Send for me, within my limits' });
    const review = page.getByRole('button', { name: 'Show me each one first' });
    expect(await turnOn.getAttribute('data-variant')).toBe(
      await review.getAttribute('data-variant'),
    );
    expect(await page.locator('input[name="profileId"]:checked').count()).toBe(0);
    expect(await axe(page)).toEqual([]);
    await review.click();
    await page.getByText('You will see each application before it goes').waitFor();
    expect(stored()).toBeNull();
    expect(calls).toContain('POST /v1/onboarding/steps/send_approval');
    expect(calls.some((c) => c.startsWith('PUT '))).toBe(false);
    await context.close();
  });

  it('turning on needs a step-up, carries the choices through it, and finishes the onboarding step', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/onboarding`);
    await page.getByLabel('Staff engineer').check();
    await page.getByLabel(/Up to this many applications a day/).fill('7');
    await page.getByLabel(/Only jobs with a fit of at least/).fill('65');
    await page.getByRole('button', { name: 'Send for me, within my limits' }).click();
    await confirmIt(page);
    await page.getByText('Automatic sending is on, within the limits you set.').waitFor();
    expect(stepped).toBe(true);
    expect(stored()?.scope).toMatchObject({
      profileIds: [P1],
      dailyLimit: 7,
      minFit: 65,
      answerGroups: ['contact', 'history'],
    });
    expect(bodies).toContainEqual(expect.objectContaining({ version, client: 'web' }));
    expect(onboardingDone).toBe(true);
    await context.close();
  });

  it('settings: narrowing needs no step-up, widening does, and Stop works at once (T-955 AC 3)', async () => {
    approval = grantedApproval();
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/sending`);
    await page.getByText('Automatic sending is on.').waitFor();
    expect(await axe(page)).toEqual([]);

    await page.getByLabel(/Up to this many applications a day/).fill('3');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByText('Your limits are tighter now').waitFor();
    expect(stored()?.scope.dailyLimit).toBe(3);
    expect(stepped).toBe(false);
    expect(calls).toContain('PATCH /v1/send-approval');

    await page.getByLabel('Engineering manager').check();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await confirmIt(page);
    await page.getByText('Automatic sending is on, within the limits you set.').waitFor();
    expect(stored()?.scope.profileIds).toEqual([P1, P2]);
    expect(stepped).toBe(true);

    await page.getByRole('button', { name: 'Stop automatic sending' }).click();
    await page.getByText('Automatic sending is off.').first().waitFor();
    expect(stored()?.status).toBe('withdrawn');
    expect(await page.getByRole('button', { name: 'Stop automatic sending' }).count()).toBe(0);
    await context.close();
  });

  it('settings: new wording pauses sending and asks again; a wording change while open is refused', async () => {
    approval = grantedApproval();
    version = SEND_APPROVAL_VERSION + 1;
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/sending`);
    await page.getByText('The wording changed after you agreed to it').waitFor();
    await page.getByText('Automatic sending is paused').waitFor();
    // A page that was opened before the wording moved again carries the old version.
    await page.locator('input[name="version"]').evaluate((el: HTMLInputElement) => {
      el.value = '1';
    });
    await page.getByLabel('Staff engineer').check();
    await page.getByRole('button', { name: 'Turn on automatic sending' }).click();
    await confirmIt(page);
    await page.getByText('The wording changed while this page was open').waitFor();
    expect(stored()?.textVersion).toBe(SEND_APPROVAL_VERSION);
    await context.close();
  });

  it('a scope with no profile is refused before anything is sent', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/sending`);
    await page.getByRole('button', { name: 'Turn on automatic sending' }).click();
    await page.getByText('That did not look right').waitFor();
    expect(calls.some((c) => c.startsWith('PUT ') || c.startsWith('PATCH '))).toBe(false);
    await context.close();
  });
});
