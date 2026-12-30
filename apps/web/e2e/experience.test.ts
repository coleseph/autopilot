/**
 * Experience bank (T-721).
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

describe('experience bank (T-721)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000a1';
  const ITEM = '0190f000-0000-7000-8000-0000000003a1';
  const FACT = '0190f000-0000-7000-8000-0000000004a1';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  const bodies: unknown[] = [];
  interface FakeFact {
    id: string;
    itemId: string | null;
    text: string;
    verified: boolean;
    neverUse: boolean;
    isNew: boolean;
    userEdited: boolean;
    origin: 'resume' | 'user';
    hasSource: boolean;
  }
  let facts: FakeFact[] = [];
  let apiBase = '';
  const IMPORT = '0190f000-0000-7000-8000-0000000005a1';
  const UPLOADED = '0190f000-0000-7000-8000-0000000006a1';
  let filePolls = 0;
  let importPolls = 0;
  const importView = (status: string) => ({
    id: IMPORT,
    fileId: UPLOADED,
    status,
    errorCode: null,
    nameCheck: null,
    stats: status === 'review' ? { roles: 1, facts: 3, new: 2, merged: 1 } : null,
    createdAt: '2026-12-19T00:00:00.000Z',
  });
  let items: { id: string; title: string }[] = [];
  const full = (f: FakeFact) => ({ ...f, metric: null, tools: [], isPublic: false });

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
        const body =
          raw === '' || req.method === 'PUT' ? {} : (JSON.parse(raw) as Record<string, unknown>);
        const fact = /^\/v1\/experience\/facts\/([0-9a-f-]{36})(\/source)?$/.exec(url);
        if (url === '/v1/auth/me') {
          send(200, {
            userId: USER,
            audience: 'web',
            stepUpFresh: false,
            aiAllowed: true,
            aiConsent: { ask: false, answer: 'granted', version: 1 },
            linkPending: false,
          });
        } else if (url === '/v1/experience' && req.method === 'GET') {
          send(200, {
            items: items.map((i) => ({
              ...i,
              kind: 'role',
              origin: 'resume',
              employer: 'Acme',
              location: null,
              employmentType: null,
              start: { date: '2021-03-01', precision: 'month' },
              end: null,
              isCurrent: true,
              facts: facts.filter((f) => f.itemId === i.id).map(full),
            })),
            otherFacts: facts.filter((f) => f.itemId === null).map(full),
            projects: [],
            skills: [],
            latestImportId: null,
          });
        } else if (url === '/v1/experience/items' && req.method === 'POST') {
          bodies.push(body);
          if (typeof body.title !== 'string' || body.title === '') {
            send(400, {
              error: {
                code: 'invalid_request',
                message: 'x',
                traceId: 't',
                details: [{ path: 'body.title', code: 'too_small' }],
              },
            });
            return;
          }
          items.push({ id: ITEM.replace('a1', 'b2'), title: body.title });
          send(200, {});
        } else if (url === '/v1/experience/facts' && req.method === 'POST') {
          bodies.push(body);
          facts.push({
            id: FACT.replace('a1', 'c3'),
            itemId: (body.itemId as string | null) ?? null,
            text: String(body.text),
            verified: false,
            neverUse: false,
            isNew: false,
            userEdited: false,
            origin: 'user',
            hasSource: false,
          });
          send(200, {});
        } else if (fact !== null && fact[2] !== undefined) {
          send(200, {
            status: 'available',
            importId: ITEM,
            before: 'Worked on ',
            quote: 'the billing service',
            after: ' for two years.',
          });
        } else if (fact !== null && req.method === 'PATCH') {
          bodies.push(body);
          facts = facts.map((f) =>
            f.id === fact[1] ? { ...f, ...body, userEdited: 'text' in body } : f,
          );
          send(200, {});
        } else if (fact !== null && req.method === 'DELETE') {
          bodies.push({ deleted: fact[1] });
          facts = facts.filter((f) => f.id !== fact[1]);
          send(200, { deleted: true });
        } else if (url === '/v1/files/uploads' && req.method === 'POST') {
          bodies.push(body);
          send(200, {
            fileId: UPLOADED,
            uploadUrl: `${apiBase}/put`,
            uploadHeaders: {},
            expiresInSeconds: 300,
          });
        } else if (url === '/put' && req.method === 'PUT') {
          bodies.push({ put: raw.length });
          send(200, {});
        } else if (url === `/v1/files/${UPLOADED}/complete`) {
          send(200, { fileId: UPLOADED, status: 'pending' });
        } else if (url === `/v1/files/${UPLOADED}` && req.method === 'GET') {
          filePolls += 1; // the scan finishes on the second look
          send(200, {
            fileId: UPLOADED,
            status: filePolls < 2 ? 'pending' : 'clean',
            purpose: 'resume',
            sizeBytes: 12,
          });
        } else if (url === '/v1/experience/imports' && req.method === 'POST') {
          bodies.push(body);
          send(200, importView('queued'));
        } else if (url === `/v1/experience/imports/${IMPORT}` && req.method === 'GET') {
          importPolls += 1; // parsing first, then ready for review
          send(200, importView(importPolls < 2 ? 'parsing' : 'review'));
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
    bodies.length = 0;
    filePolls = 0;
    importPolls = 0;
    items = [{ id: ITEM, title: 'Backend engineer' }];
    facts = [
      {
        id: FACT,
        itemId: ITEM,
        text: 'Built the billing service',
        verified: false,
        neverUse: false,
        isNew: true,
        userEdited: false,
        origin: 'resume',
        hasSource: true,
      },
    ];
  });

  const axe = async (page: Page) =>
    (
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help} ${JSON.stringify(v.nodes.map((n) => n.target))}`);
  const signedIn = () =>
    browser.newContext({
      extraHTTPHeaders: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
    });

  it('reviews a new fact: source, verify, never use, edit, remove, with axe on each state', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/experience`);
    await page.getByRole('heading', { level: 1, name: 'Experience' }).waitFor();
    await page.getByText('1 fact needs your review').waitFor();
    expect(await axe(page)).toEqual([]);

    await page.getByRole('link', { name: /Show source/ }).click();
    await page.locator('mark', { hasText: 'the billing service' }).waitFor();
    expect(await axe(page)).toEqual([]);

    await page.getByRole('button', { name: /^Verify: Built the billing service/ }).click();
    await page.getByText('Marked as verified.').waitFor();
    expect(bodies.at(-1)).toEqual({ verified: true });

    await page.getByRole('button', { name: /^Never use: Built the billing service/ }).click();
    await page.getByText('Autopilot will never use this fact.').waitFor();
    expect(bodies.at(-1)).toEqual({ neverUse: true });

    await page.getByText('Edit or remove', { exact: true }).first().click();
    await page.locator(`#fact-${FACT}`).fill('Built and ran the billing service');
    await page.getByRole('button', { name: 'Save fact' }).click();
    await page.getByText('Fact saved.').waitFor();
    expect(bodies.at(-1)).toEqual({ text: 'Built and ran the billing service' });
    expect(await axe(page)).toEqual([]);

    await page.getByText('Edit or remove', { exact: true }).first().click();
    await page.getByRole('button', { name: /^Remove fact:/ }).click();
    await page.getByText('Fact removed.').waitFor();
    expect(bodies.at(-1)).toEqual({ deleted: FACT });
    await context.close();
  });

  it('adds a role with the error beside the field, then a fact, by keyboard', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/experience`);
    await page.getByRole('heading', { level: 2, name: 'Add a role, project or school' }).waitFor();

    // T-844: prompts for someone with little paid work, closed for someone who has a job on file.
    const ideas = page.getByRole('list', { name: 'What counts as experience' });
    expect(await ideas.isVisible()).toBe(false);
    await page.getByText('Not much paid work yet? Here is what counts').click();
    await ideas.getByText('Projects:').waitFor();
    expect(await axe(page)).toEqual([]);

    await page.locator('#new-item-title').focus();
    await page.keyboard.press('Enter');
    await page.locator('#new-item-title-err').waitFor();
    expect(await page.locator('#new-item-title').getAttribute('aria-invalid')).toBe('true');
    expect(await axe(page)).toEqual([]);

    await page.locator('#new-item-title').fill('Staff engineer');
    await page.locator('#new-item-start').fill('2024-02');
    await page.keyboard.press('Enter');
    await page.getByText('Added.').waitFor();
    expect(bodies.at(-1)).toMatchObject({
      title: 'Staff engineer',
      start: { date: '2024-02-01', precision: 'month' },
    });

    await page.locator('#new-item-title').fill('Campus bus tracker');
    await page.locator('#new-item-kind').selectOption({ label: 'Project' });
    await page.getByRole('button', { name: 'Add to my experience' }).click();
    // The notice from the entry before is still on the page, so wait for this entry itself.
    await page.getByRole('heading', { level: 3, name: /^Campus bus tracker/ }).waitFor();
    expect(bodies.at(-1)).toMatchObject({ title: 'Campus bus tracker', kind: 'project' });

    await page.locator('#new-fact-other').fill('Led the migration to Postgres');
    await page.getByRole('button', { name: 'Add fact' }).last().click();
    await page.getByText('Fact added.').waitFor();
    expect(bodies.at(-1)).toEqual({ itemId: null, text: 'Led the migration to Postgres' });
    await page
      .getByRole('region', { name: 'Other facts' })
      .getByText('Led the migration to Postgres', { exact: true })
      .first()
      .waitFor();
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('imports a resume: upload, scan, progress, then the facts wait for review', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/experience`);
    await page.getByRole('heading', { level: 2, name: 'Import a resume' }).waitFor();
    expect(await axe(page)).toEqual([]);

    await page.getByLabel('Resume (PDF or Word, 4 MB or less)').setInputFiles({
      name: 'cv.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7 a resume'),
    });
    await page.getByRole('button', { name: 'Import resume' }).click();
    await page.getByText('Importing your resume.').waitFor();
    expect(bodies).toContainEqual({
      purpose: 'resume',
      filename: 'cv.pdf',
      contentType: 'application/pdf',
      sizeBytes: 17,
    });
    expect(bodies).toContainEqual({ fileId: UPLOADED });
    await page.getByRole('listitem').filter({ hasText: 'Finding roles and facts (now)' }).waitFor();
    expect(await axe(page)).toEqual([]);

    await page.getByRole('link', { name: 'Check again' }).click();
    await page.getByText('Your resume was imported.').waitFor();
    await page.getByText('2 new facts added, 1 matched facts you already had.').waitFor();
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('refuses a file type the policy does not take, before anything is uploaded', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/experience`);
    await page.getByLabel('Resume (PDF or Word, 4 MB or less)').setInputFiles({
      name: 'cv.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('plain'),
    });
    await page.getByRole('button', { name: 'Import resume' }).click();
    await page.getByText('Choose a PDF or a Word (.docx) file of 4 MB or less.').waitFor();
    expect(bodies).toEqual([]);
    expect(await axe(page)).toEqual([]);
    await context.close();
  });
});
