/**
 * Agents (T-724).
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

describe('agents (T-724)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000d1';
  const PENDING = '0190f000-0000-7000-8000-0000000000d2';
  const APPROVED = '0190f000-0000-7000-8000-0000000000d3';
  const DONE = '0190f000-0000-7000-8000-0000000000d4';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let st = new Map<string, string>();
  let killed = false;
  let copyChannel = false;
  const calls: string[] = [];

  const view = (id: string, status: string, body: string) => ({
    id,
    agentType: 'outreach',
    kind: 'outreach_email',
    status,
    createdAt: '2026-12-20T00:00:00.000Z',
    expiresAt: status === 'pending_approval' ? '2099-01-01T00:00:00.000Z' : null,
    channel: 'mailto',
    recipientName: 'Pat Lee',
    recipientEmailMasked: 'p•••@acme.com',
    subject: 'Quick hello',
    body,
  });

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      const send = (code: number, v: unknown) => {
        res.statusCode = code;
        res.end(JSON.stringify(v));
      };
      const stepped = (req.headers.cookie ?? '').includes('__Host-ap_stepup=ok');
      calls.push(`${req.method ?? ''} ${url}`);
      const m = /^\/v1\/agents\/actions\/([0-9a-f-]{36})\/(approve|reject|execute)$/.exec(url);
      if (url === '/v1/auth/me') {
        send(200, {
          userId: USER,
          audience: 'web',
          stepUpFresh: false,
          aiAllowed: false,
          aiConsent: { ask: false, answer: 'declined', version: 1 },
          linkPending: false,
        });
      } else if (url.startsWith('/v1/agents/actions?')) {
        send(200, {
          items: [
            view(PENDING, st.get(PENDING) ?? 'pending_approval', 'Hi Pat, I admire your team.'),
            view(APPROVED, st.get(APPROVED) ?? 'approved', 'Second draft.'),
            view(DONE, 'executed', 'Old draft.'),
          ],
          nextCursor: null,
        });
      } else if (m !== null && req.method === 'POST') {
        const id = m[1] ?? '';
        if (killed) {
          send(409, {
            error: {
              code: 'conflict',
              message: 'The action cannot be taken.',
              details: [{ path: '', code: 'kill_switch' }],
              traceId: 't',
            },
          });
        } else if (m[2] === 'approve') {
          if (!stepped) {
            send(403, {
              error: {
                code: 'step_up_required',
                message: 'Recent authentication required',
                traceId: 't',
              },
            });
            return;
          }
          st.set(id, 'approved');
          send(200, { id, status: 'approved' });
        } else if (m[2] === 'reject') {
          st.set(id, 'rejected');
          send(200, { id, status: 'rejected' });
        } else {
          send(200, {
            id,
            handoff: copyChannel
              ? { channel: 'copy', text: 'Hi Pat,\nCopy me.' }
              : { channel: 'mailto', url: 'mailto:pat@acme.com?subject=Quick%20hello&body=Hi' },
          });
        }
      } else if (url === '/v1/auth/step-up/challenge' && req.method === 'POST') {
        send(200, { challengeId: 'challenge-1' });
      } else if (url === '/v1/auth/step-up/verify' && req.method === 'POST') {
        res.setHeader('set-cookie', '__Host-ap_stepup=ok; Path=/; Secure; HttpOnly; Max-Age=300');
        send(200, { method: 'totp' });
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
  beforeEach(() => {
    st = new Map();
    killed = false;
    copyChannel = false;
    calls.length = 0;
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
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('lists drafts by state and never acts without a click', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/agents`);
    await page.getByRole('heading', { name: 'Waiting for you' }).waitFor();
    expect(await page.getByText('Hi Pat, I admire your team.').count()).toBe(1);
    expect(await page.getByText('Old draft.').count()).toBe(1);
    expect(await page.getByRole('link', { name: 'Manage your contacts' }).count()).toBe(1);
    expect(calls.some((c) => c.startsWith('POST '))).toBe(false);
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('approves one draft after a step-up, and nothing else changes', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/agents`);
    await page.getByRole('button', { name: 'Approve this draft' }).click();
    await page.getByRole('heading', { name: 'Confirm it is you' }).waitFor();
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.getByLabel(/Code from your authenticator app/).fill('123456');
    await page.getByRole('button', { name: 'Confirm and approve' }).click();
    await page.getByText(/Approved\. Nothing was sent/).waitFor();
    expect(calls).toContain(`POST /v1/agents/actions/${PENDING}/approve`);
    expect(calls.filter((c) => c.endsWith('/execute') || c.endsWith('/reject'))).toEqual([]);
    await context.close();
  });

  it('rejects a draft', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/agents`);
    await page.getByRole('button', { name: 'Reject' }).click();
    await page.getByText(/Rejected\. The draft was discarded/).waitFor();
    expect(calls).toContain(`POST /v1/agents/actions/${PENDING}/reject`);
    await context.close();
  });

  it('hands an approved draft back as a mailto link, or as text to copy', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/agents`);
    await page.getByRole('button', { name: 'Get my message' }).click();
    const link = page.getByRole('link', { name: 'Open in my email app' });
    await link.waitFor();
    expect(await link.getAttribute('href')).toMatch(/^mailto:/);
    expect(page.url()).not.toContain('pat@acme.com');
    copyChannel = true;
    await page.reload();
    await page.getByRole('button', { name: 'Get my message' }).click();
    await page.getByLabel('Copy this text').waitFor();
    expect(await page.getByLabel('Copy this text').inputValue()).toBe('Hi Pat,\nCopy me.');
    await context.close();
  });

  it('says why when the API refuses, in plain words', async () => {
    killed = true;
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/agents`);
    await page.getByRole('button', { name: 'Reject' }).click();
    await page.getByText(/Agents are switched off for now/).waitFor();
    await page.getByRole('button', { name: 'Get my message' }).click();
    await page
      .getByText(/Agents are switched off for now/)
      .first()
      .waitFor();
    await context.close();
  });
});
