/**
 * The resume and the fact review on the onboarding page (T-853 part 3). Neither has a button that
 * finishes it: the fake API ticks each step the way the server does, once its data is there.
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { freePort, settled, startServer, waitFor } from './support/harness.js';

const id = (n: number) => `0190f000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const IMPORT = id(5);
const UPLOADED = id(6);
const STEPS = [
  ['titles', 'Pick your titles'],
  ['profile', 'Create your first profile'],
  ['targets', 'Set your targets'],
  ['ai_consent', 'Choose how AI is used'],
  ['resume', 'Upload your resume'],
  ['fact_review', 'Review your experience'],
  ['standard_questions', 'Standard application questions'],
] as const;

interface Fact {
  id: string;
  text: string;
  verified: boolean;
  neverUse: boolean;
}

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

describe('onboarding resume and fact review (T-853 part 3)', () => {
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let apiBase = '';
  let importPolls = 0;
  let imported = false;
  let facts: Fact[] = [];
  const calls: string[] = [];

  const done = (s: string) =>
    ['titles', 'profile', 'targets', 'ai_consent'].includes(s) ||
    (s === 'resume' && imported) ||
    (s === 'fact_review' &&
      imported &&
      facts.some((f) => f.verified && !f.neverUse) &&
      facts.every((f) => f.verified || f.neverUse));
  const view = () => {
    const current = STEPS.find(([s]) => !done(s))?.[0] ?? null;
    return {
      steps: STEPS.map(([s, label]) => ({
        id: s,
        label,
        skippable: false,
        status: done(s) ? 'done' : s === current ? 'current' : 'upcoming',
      })),
      currentStep: current,
      complete: false,
    };
  };
  const importView = (status: string) => ({
    id: IMPORT,
    fileId: UPLOADED,
    status,
    errorCode: null,
    nameCheck: null,
    stats: status === 'review' ? { roles: 1, facts: 2, new: 2, merged: 0 } : null,
    createdAt: '2027-01-01T00:00:00.000Z',
  });

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        calls.push(`${req.method ?? ''} ${url}`);
        const fact = /^\/v1\/experience\/facts\/([0-9a-f-]{36})$/.exec(url);
        if (url === '/v1/auth/me') {
          send(200, {
            userId: id(99),
            audience: 'web',
            stepUpFresh: false,
            aiAllowed: true,
            aiConsent: { ask: false, answer: 'granted', version: 1 },
            linkPending: false,
          });
        } else if (url === '/v1/onboarding') {
          send(200, view());
        } else if (url === '/v1/experience' && req.method === 'GET') {
          send(200, {
            items: [],
            otherFacts: facts.map((f) => ({
              ...f,
              itemId: null,
              metric: null,
              tools: [],
              origin: 'resume',
              isPublic: false,
              isNew: !f.verified,
              userEdited: false,
              hasSource: true,
            })),
            projects: [],
            skills: [],
            latestImportId: imported ? IMPORT : null,
          });
        } else if (fact !== null && req.method === 'PATCH') {
          const body = JSON.parse(raw) as Partial<Fact>;
          facts = facts.map((f) => (f.id === fact[1] ? { ...f, ...body } : f));
          send(200, {});
        } else if (url === '/v1/files/uploads' && req.method === 'POST') {
          send(200, {
            fileId: UPLOADED,
            uploadUrl: `${apiBase}/put`,
            uploadHeaders: {},
            expiresInSeconds: 300,
          });
        } else if (url === '/put' && req.method === 'PUT') {
          send(200, {});
        } else if (url === `/v1/files/${UPLOADED}/complete`) {
          send(200, { fileId: UPLOADED, status: 'pending' });
        } else if (url === `/v1/files/${UPLOADED}` && req.method === 'GET') {
          send(200, { fileId: UPLOADED, status: 'clean', purpose: 'resume', sizeBytes: 12 });
        } else if (url === '/v1/experience/imports' && req.method === 'POST') {
          send(200, importView('queued'));
        } else if (url === `/v1/experience/imports/${IMPORT}` && req.method === 'GET') {
          importPolls += 1; // parsing first, then read to the end with two facts
          if (importPolls >= 2 && !imported) {
            imported = true;
            facts = [
              {
                id: id(41),
                text: 'Ran the support desk for 40 stores',
                verified: false,
                neverUse: false,
              },
              {
                id: id(42),
                text: 'Won the regional sales prize',
                verified: false,
                neverUse: false,
              },
            ];
          }
          send(200, importView(imported ? 'review' : 'parsing'));
        } else {
          send(404, {});
        }
      });
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    const apiPort = (api.address() as { port: number }).port;
    apiBase = `http://127.0.0.1:${String(apiPort)}`;
    const port = await freePort();
    webBase = `http://127.0.0.1:${String(port)}`;
    web = startServer(port, {
      API_INTERNAL_ORIGIN: apiBase,
      AUTOPILOT_ENV: 'test',
    });
    await waitFor(webBase);
  });
  afterAll(() => {
    web.kill();
    api.close();
  });
  beforeEach(() => {
    importPolls = 0;
    imported = false;
    facts = [];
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

  it("T-853 AC 2: the resume and the fact review are done on the page and ticked by the server, never by the person's word", async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/onboarding`);
    await page.getByRole('status').filter({ hasText: 'Step 5 of 6' }).waitFor();
    await page.getByRole('link', { name: "I don't have one" }).waitFor();
    expect(await page.getByRole('button', { name: 'I have finished this step' }).count()).toBe(0);
    expect(await axe(page)).toEqual([]);
    await page.getByLabel('Resume (PDF or Word, 4 MB or less)').setInputFiles({
      name: 'cv.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7 a resume'),
    });
    await page.getByRole('button', { name: 'Upload my resume' }).click();
    await page.getByText('Reading your resume.').waitFor();
    await page.getByRole('link', { name: 'Check again' }).click();
    await page.getByRole('link', { name: 'Check the facts we found' }).click();
    // The import was read to the end: the resume step is done and the facts wait, one by one.
    await page.getByRole('status').filter({ hasText: '2 facts wait for you.' }).waitFor();
    expect(await page.getByRole('button', { name: 'I have finished this step' }).count()).toBe(0);
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: /^This is right: Ran the support desk/ }).click();
    await page.getByRole('status').filter({ hasText: 'One fact waits for you.' }).waitFor();
    await page.getByRole('button', { name: /^Never use: Won the regional/ }).click();
    await page.getByText('You are set up').waitFor();
    expect(facts).toEqual([
      expect.objectContaining({ verified: true, neverUse: false }),
      expect.objectContaining({ verified: false, neverUse: true }),
    ]);
    // No step was recorded by a press: the server ticked both.
    expect(calls.some((c) => c.startsWith('POST /v1/onboarding/steps/'))).toBe(false);
    await context.close();
  });

  it('says what went wrong with the file beside the upload, and uploads nothing', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/onboarding`);
    await page.getByLabel('Resume (PDF or Word, 4 MB or less)').setInputFiles({
      name: 'cv.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('a resume'),
    });
    await page.getByRole('button', { name: 'Upload my resume' }).click();
    await page.getByRole('alert').filter({ hasText: 'Choose a PDF or a Word' }).waitFor();
    expect(calls.some((c) => c.startsWith('POST /v1/files'))).toBe(false);
    await context.close();
  });
});
