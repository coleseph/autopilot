/**
 * Profiles (T-721).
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

describe('profiles (T-721)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000a1';
  const TITLE_A = '0190f000-0000-7000-8000-0000000002a1';
  const TITLE_B = '0190f000-0000-7000-8000-0000000002b2';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  const bodies: unknown[] = [];
  interface FakeProfile {
    id: string;
    name: string;
    isDefault: boolean;
    archivedAt: string | null;
    [k: string]: unknown;
  }
  const mk = (n: number, over: Partial<FakeProfile> = {}): FakeProfile => ({
    id: `0190f000-0000-7000-8000-0000000001${String(n).padStart(2, '0')}`,
    name: `Profile ${String(n)}`,
    isDefault: n === 1,
    autonomy: null,
    dailyCap: null,
    weeklyCap: null,
    fitThreshold: null,
    contactEmailOverride: null,
    archivedAt: null,
    createdAt: `2026-12-0${String(n)}T00:00:00.000Z`,
    titles: [],
    resumeVariants: [],
    ...over,
  });
  let profiles: FakeProfile[] = [];
  let prefs: Record<string, unknown> = {};
  const overrides = new Set<string>();

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      const idOf = /\/v1\/profiles\/([0-9a-f-]{36})\/([a-z-]+)$/.exec(url);
      const plain = /^\/v1\/profiles\/([0-9a-f-]{36})$/.exec(url);
      if (url === '/v1/auth/me') {
        send(200, {
          userId: USER,
          audience: 'web',
          stepUpFresh: false,
          aiAllowed: false,
          aiConsent: { ask: false, answer: 'declined', version: 1 },
          linkPending: false,
        });
      } else if (url.startsWith('/v1/catalog/titles')) {
        const q = new URL(url, 'http://x').searchParams.get('q') ?? '';
        const all = [
          { id: TITLE_A, title: 'Platform Engineer', familyName: 'Software', seniority: null },
          {
            id: TITLE_B,
            title: 'Site Reliability Engineer',
            familyName: 'Software',
            seniority: null,
          },
        ].filter((t) => t.title.toLowerCase().includes(q.toLowerCase()));
        send(200, {
          hits: all,
          attributions: [
            {
              tag: 'onet',
              text: 'Title data: O*NET.',
              licence: 'CC BY 4.0',
              url: 'https://example.com/cc',
            },
          ],
        });
      } else if (idOf !== null && idOf[2] === 'preferences') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          if (req.method === 'PUT') {
            const body = JSON.parse(raw) as Record<string, unknown>;
            bodies.push(body);
            if (typeof body.compFloor === 'number' && body.compFloor > 5_000_000) {
              send(400, {
                error: {
                  code: 'invalid_request',
                  message: 'x',
                  traceId: 't',
                  details: [{ path: 'body.compFloor', code: 'too_big' }],
                },
              });
              return;
            }
            prefs = { ...prefs, ...body };
          }
          send(200, { profileId: idOf[1], ...prefs });
        });
      } else if (idOf !== null && idOf[2] === 'resolved') {
        send(200, {
          settings: { autonomy: 'manual', dailyCap: 10, weeklyCap: 50, fitThreshold: 70 },
          allowance: { day: 10, week: 50 },
          intents: [
            {
              key: 'notice_period',
              rule: 'profile_overridable',
              kind: overrides.has('notice_period') ? 'profile_override' : 'account',
            },
            { key: 'legal_name', rule: 'account_only', kind: 'account' },
          ],
          ignoredOverrides: [],
        });
      } else if (/\/overrides\//.test(url)) {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          const key = url.split('/overrides/')[1] ?? '';
          if (req.method === 'PUT') {
            bodies.push({ override: key, ...(JSON.parse(raw) as object) });
            overrides.add(key);
            send(200, { intentKey: key, confirmedAt: '2026-12-20T00:00:00.000Z' });
          } else {
            bodies.push({ cleared: key });
            overrides.delete(key);
            send(200, { deleted: true });
          }
        });
      } else if (plain !== null && req.method === 'GET') {
        const p = profiles.find((x) => x.id === plain[1]);
        if (p === undefined)
          send(404, { error: { code: 'not_found', message: 'x', traceId: 't' } });
        else send(200, p);
      } else if (plain !== null && req.method === 'PATCH') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          const body = JSON.parse(raw) as Record<string, unknown>;
          bodies.push(body);
          if (typeof body.dailyCap === 'number' && body.dailyCap > 25) {
            send(400, {
              error: {
                code: 'invalid_request',
                message: 'x',
                traceId: 't',
                details: [{ path: 'body.dailyCap', code: 'too_big' }],
              },
            });
            return;
          }
          profiles = profiles.map((x) => (x.id === plain[1] ? { ...x, ...body } : x));
          send(
            200,
            profiles.find((x) => x.id === plain[1]),
          );
        });
      } else if (idOf !== null && idOf[2] === 'titles' && req.method === 'PUT') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          const body = JSON.parse(raw) as { titles: { titleId: string; priority: number }[] };
          bodies.push(body);
          const names: Record<string, string> = {
            [TITLE_A]: 'Platform Engineer',
            [TITLE_B]: 'Site Reliability Engineer',
          };
          profiles = profiles.map((x) =>
            x.id === idOf[1]
              ? {
                  ...x,
                  titles: body.titles.map((t) => ({
                    titleId: t.titleId,
                    title: names[t.titleId] ?? '',
                    seniorityLevelId: null,
                    priority: t.priority,
                  })),
                }
              : x,
          );
          send(
            200,
            profiles.find((x) => x.id === idOf[1]),
          );
        });
      } else if (url.startsWith('/v1/profiles') && req.method === 'GET' && idOf === null) {
        send(200, { items: profiles });
      } else if (url === '/v1/profiles' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          const body = JSON.parse(raw) as { name?: string };
          bodies.push(body);
          if (typeof body.name !== 'string' || body.name.trim() === '') {
            send(400, {
              error: {
                code: 'invalid_request',
                message: 'x',
                traceId: 't',
                details: [{ path: 'body.name', code: 'too_small' }],
              },
            });
            return;
          }
          const p = mk(profiles.length + 1, { name: body.name, isDefault: false });
          profiles = [...profiles, p];
          send(200, p);
        });
      } else if (idOf !== null && req.method === 'POST') {
        const target = profiles.find((p) => p.id === idOf[1]);
        if (target === undefined) {
          send(404, { error: { code: 'not_found', message: 'x', traceId: 't' } });
          return;
        }
        if (idOf[2] === 'duplicate') {
          profiles = [
            ...profiles,
            mk(profiles.length + 1, { name: `${target.name} (copy)`, isDefault: false }),
          ];
        } else if (idOf[2] === 'make-default') {
          profiles = profiles.map((p) => ({ ...p, isDefault: p.id === target.id }));
        } else if (idOf[2] === 'archive') {
          profiles = profiles.map((p) =>
            p.id === target.id ? { ...p, archivedAt: '2026-12-10T00:00:00.000Z' } : p,
          );
        }
        send(200, target);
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
    bodies.length = 0;
    profiles = [mk(1)];
    overrides.clear();
    prefs = {
      compFloor: null,
      compTarget: null,
      compCurrency: 'USD',
      compBasis: 'base',
      locations: [],
      workModes: [],
      relocationOk: null,
      companySizes: [],
      industries: [],
      excludedCompanies: [],
      unresolvedCompanyNames: [],
      visaSponsorshipNeeded: null,
      startDate: null,
    };
  });

  const axe = async (page: Page) =>
    (
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);
  const signedIn = () =>
    browser.newContext({
      extraHTTPHeaders: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
    });
  /** Keyboard only: Tab until the element with this id has focus. */
  async function tabTo(page: Page, id: string) {
    for (let i = 0; i < 60; i++) {
      if ((await page.evaluate(() => document.activeElement?.id)) === id) return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`could not reach #${id} with Tab`);
  }

  it('creates a profile with the keyboard alone, with the API’s field error next to the field', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/profiles`);
    await page.getByRole('heading', { name: 'Create a profile' }).waitFor();
    expect(await axe(page)).toEqual([]);

    // An empty name: the API's issue appears beside the field and the field is marked invalid.
    await tabTo(page, 'p-name');
    await page.keyboard.press('Enter');
    await page.locator('#p-name-err').waitFor();
    expect(await page.locator('#p-name-err').innerText()).toMatch(/too short/);
    expect(await page.locator('#p-name').getAttribute('aria-invalid')).toBe('true');
    expect(await page.locator('#p-name').getAttribute('aria-describedby')).toBe('p-name-err');
    expect(await axe(page)).toEqual([]);

    // A real name, still keyboard only.
    await page.locator('body').click({ position: { x: 1, y: 1 } });
    await tabTo(page, 'p-name');
    await page.keyboard.type('Platform engineer');
    await page.keyboard.press('Enter');
    await page.getByText('Profile created.').waitFor();
    expect(bodies.at(-1)).toEqual({ name: 'Platform engineer' });
    // Create lands on the new profile's own page.
    await page.getByRole('heading', { level: 1, name: /Platform engineer/ }).waitFor();
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('duplicates, makes default and archives from the list', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/profiles`);
    await page.getByRole('button', { name: 'Duplicate: Profile 1' }).click();
    await page.getByText('Profile copied').waitFor();
    expect(await page.getByText('Profile 1 (copy)').count()).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Make default: Profile 1 (copy)' }).click();
    await page.getByText('This is now your default profile.').waitFor();
    await page.getByRole('button', { name: 'Archive: Profile 1', exact: true }).click();
    await page.getByText('Profile archived.').waitFor();
    expect(
      await page.getByRole('button', { name: 'Archive: Profile 1', exact: true }).count(),
    ).toBe(0);
    await page.getByRole('link', { name: 'Show archived profiles' }).click();
    expect(await page.getByText('Archived', { exact: true }).count()).toBe(1);
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('edits settings with the error beside the field, and adds and removes target titles by keyboard', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    const id = profiles[0]?.id ?? '';
    await page.goto(`${webBase}/profiles/${id}`);
    await page.getByRole('heading', { level: 1, name: /Profile 1/ }).waitFor();
    expect(await axe(page)).toEqual([]);

    // A limit the API refuses: its message appears beside the field.
    await page.locator('#s-daily').fill('99');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.locator('#s-daily-err').waitFor();
    expect(await page.locator('#s-daily').getAttribute('aria-invalid')).toBe('true');
    expect(await axe(page)).toEqual([]);

    await page.locator('#s-daily').fill('5');
    await page.locator('#s-name').fill('Backend roles');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.getByText('Settings saved.').waitFor();
    expect(bodies.at(-1)).toMatchObject({ name: 'Backend roles', dailyCap: 5, weeklyCap: null });

    // Search, add with the keyboard, see the attribution notice, then remove.
    await page.locator('body').click({ position: { x: 1, y: 1 } });
    await tabTo(page, 't-q');
    await page.keyboard.type('platform');
    await page.keyboard.press('Enter');
    await page.getByRole('list', { name: 'Search results' }).waitFor();
    await page.getByText('CC BY 4.0').waitFor();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Add Platform Engineer' }).click();
    await page.getByText('Target title added.').waitFor();
    expect(bodies.at(-1)).toEqual({ titles: [{ titleId: TITLE_A, priority: 0 }] });
    await page.getByRole('list', { name: 'Current target titles' }).waitFor();
    await page.getByRole('button', { name: 'Remove Platform Engineer' }).click();
    await page.getByText('Target title removed.').waitFor();
    expect(bodies.at(-1)).toEqual({ titles: [] });
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('saves job preferences with the error beside the field', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    const id = profiles[0]?.id ?? '';
    await page.goto(`${webBase}/profiles/${id}/preferences`);
    await page.getByRole('heading', { level: 1, name: 'Job preferences' }).waitFor();
    expect(await axe(page)).toEqual([]);

    await page.locator('#compFloor').fill('9000000');
    await page.getByRole('button', { name: 'Save preferences' }).click();
    await page.locator('#compFloor-err').waitFor();
    expect(await page.locator('#compFloor').getAttribute('aria-invalid')).toBe('true');
    expect(await axe(page)).toEqual([]);

    await page.locator('#compFloor').fill('150000');
    await page.locator('#locations').fill('Austin, TX | 25\nRemote');
    await page.getByLabel('Remote', { exact: true }).check();
    await page.locator('#relocationOk').selectOption('no');
    await page.getByRole('button', { name: 'Save preferences' }).click();
    await page.getByText('Preferences saved.').waitFor();
    expect(bodies.at(-1)).toMatchObject({
      compFloor: 150000,
      compCurrency: 'USD',
      locations: [{ text: 'Austin, TX', radiusMiles: 25 }, { text: 'Remote' }],
      workModes: ['remote'],
      relocationOk: false,
      visaSponsorshipNeeded: null,
    });
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('sets and clears a per-profile answer; account-only questions are not offered', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    const id = profiles[0]?.id ?? '';
    await page.goto(`${webBase}/profiles/${id}/answers`);
    await page.getByRole('heading', { level: 2, name: 'Notice period' }).waitFor();
    expect(await page.getByText('Legal name').count()).toBe(0);
    expect(await axe(page)).toEqual([]);
    await page.locator('#ov-notice_period').fill('Four weeks');
    await page.getByRole('button', { name: 'Save answer: Notice period' }).click();
    await page.getByText('Answer saved for this profile.').waitFor();
    expect(bodies.at(-1)).toEqual({ override: 'notice_period', value: 'Four weeks' });
    // The saved value is never echoed back.
    expect(await page.getByText('Four weeks').count()).toBe(0);
    await page.getByRole('button', { name: 'Clear answer: Notice period' }).click();
    await page.getByText('Answer cleared.').waitFor();
    expect(bodies.at(-1)).toEqual({ cleared: 'notice_period' });
    expect(await axe(page)).toEqual([]);
    await context.close();
  });
});
