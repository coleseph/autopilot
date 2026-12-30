/**
 * T-991: the invite form under the real content security policy. A browser applies `form-action` to
 * every redirect after a form post, so the form must end on this app and leave for the provider
 * through a plain link.
 */
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { freePort, startServer, waitFor } from './support/harness.js';

const PROVIDER = 'https://api.workos.com/user_management/authorize?x=1';

describe('entering an invite code in a browser (T-991)', () => {
  let browser: Browser;
  let api: Server;
  let web: ChildProcess;
  let base = '';

  beforeAll(async () => {
    // Nothing leaves this machine: every address but this one goes to a closed port.
    browser = await chromium.launch({
      proxy: { server: 'http://127.0.0.1:1', bypass: '127.0.0.1' },
    });
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/auth/invite') res.end(JSON.stringify({ ok: true }));
      else if (req.url === '/v1/auth/sign-in')
        res.end(JSON.stringify({ authorizationUrl: PROVIDER }));
      else {
        res.statusCode = 404;
        res.end('{}');
      }
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    const port = await freePort();
    base = `http://127.0.0.1:${String(port)}`;
    web = startServer(port, {
      API_INTERNAL_ORIGIN: `http://127.0.0.1:${String((api.address() as { port: number }).port)}`,
      AUTOPILOT_ENV: 'test',
    });
    await waitFor(base);
  });
  afterAll(async () => {
    await browser.close();
    web.kill();
    api.close();
  });

  it('T-991 AC 1: the code is taken and the sign-in starts from a link', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/login`);
    await page.getByText('New here with an invite code?').click();
    await page.getByLabel('Invite code').fill('ABCD-EFGH-IJKL');
    await page.getByRole('button', { name: 'Create my account' }).click();
    await page.waitForURL(`${base}/login?reason=invite_ready`);
    const provider = page.waitForRequest(PROVIDER);
    await page.getByRole('link', { name: 'Continue' }).click();
    await provider;
    await page.close();
  });
});
