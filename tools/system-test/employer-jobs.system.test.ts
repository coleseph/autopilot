/**
 * T-968 test 8: an employer writes a job in the app, publishes it, sees it listed, changes the form
 * and sees version 2. A real browser on the employer app, the real employer API over a real
 * database as the deployed employer login, and the real listing worker's steps in between.
 *
 * The API runs in this process because its fake sign-in provider holds the scripted sign-in; the
 * app is its production build, whose only address is that API. No candidate process is needed, and the
 * browser refuses every other host, so nothing here can reach an employer's own site.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync, type ChildProcess } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FakeProvider } from '../../apps/api/src/auth/fake-provider.js';
import { buildEmployerApp } from '../../apps/api/src/employer/app.js';
import { loadEmployerBootConfig } from '../../apps/api/src/employer/config.js';
import { composeEmployer } from '../../apps/api/src/server-employer.js';
import { questionVectors } from '../../apps/workers/src/employer-listing/checks.js';
import { runListingTick } from '../../apps/workers/src/employer-listing/tick.js';
import {
  createTestDatabase,
  loginDatabase,
  type TestDatabase,
} from '../../packages/db/src/__tests__/db.js';
import { employerRoutes } from '../../packages/contracts/src/employer.js';
import { withListingTx } from '../../packages/db/src/index.js';
import { absorb, launch, waitReady } from '../dev/dev-stack.js';
import { haveDatabase } from './harness.js';

const run = describe.runIf(haveDatabase());
const WEB_PORT = 3100;
const WEB = `http://localhost:${String(WEB_PORT)}`;
const API_PORT = 8090;
const EMAIL = 'owner@acme.test';
const APP = fileURLToPath(new URL('../../apps/employer', import.meta.url));
const APP_ENV = {
  EMPLOYER_API_INTERNAL_ORIGIN: `http://127.0.0.1:${String(API_PORT)}`,
  NEXT_TELEMETRY_DISABLED: '1',
  NEXT_DIST_DIR: '.next-system',
};

/** A verified company with one owner, who signs in as `EMAIL`. */
async function seed(pool: TestDatabase['pool'], sub: string): Promise<string> {
  const org = randomUUID();
  const user = randomUUID();
  await pool.query('INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, $2, $3)', [
    user,
    sub,
    EMAIL,
  ]);
  await pool.query(
    `INSERT INTO employer_orgs (id, name, created_by, verification_status) VALUES ($1, 'Acme', $2, 'verified')`,
    [org, user],
  );
  await pool.query(
    `INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES ($1, $2, 'owner')`,
    [org, user],
  );
  await pool.query(
    `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, status, verified_at, expires_at)
       VALUES ($1, 'acme.example', 'dns', sha256('x'), 'verified', now(), now() + interval '14 days')`,
    [org],
  );
  await pool.query(
    `INSERT INTO geo_places (id, name, ascii_name, region, country, lat, lon, population)
       VALUES ($1, 'Austin', 'Austin', 'US-TX', 'US', 30.27, -97.74, 950000)`,
    [randomUUID()],
  );
  return org;
}

/** Every text on its own axis, so no question is close to a rule's example. */
function strangers() {
  const axis = new Map<string, number>();
  return {
    embed: (_kind: unknown, _ctx: unknown, texts: readonly string[]) =>
      Promise.resolve({
        vectors: texts.map((t) => {
          if (!axis.has(t)) axis.set(t, axis.size);
          const v = new Array<number>(1024).fill(0);
          v[axis.get(t) ?? 0] = 1;
          return v;
        }),
        tokens: 1,
        costUsdMicros: 0,
      }),
  };
}

run('an employer writes, publishes and changes a job in the app (T-968 test 8)', () => {
  const undo: (() => Promise<unknown>)[] = [];
  const logs: string[] = [];
  /** What the browser complained about: a script error or anything the page's policy refused. */
  const problems: string[] = [];
  let tdb: TestDatabase;
  let org = '';
  let web: ChildProcess | undefined;
  let browser: Browser;
  let page: Page;
  let tick: () => ReturnType<typeof runListingTick>;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    undo.push(() => tdb.drop());
    const sub = `sub-${randomUUID()}`;
    org = await seed(tdb.pool, sub);
    const DATABASE_URL = await tdb.loginUrl('employer');
    // The boot check wants the deployed login's name; each test database has its own logins.
    const named = new URL(DATABASE_URL);
    named.username = 'autopilot_employer_login';
    const cfg = loadEmployerBootConfig({
      ENV: 'test',
      DATABASE_URL: named.href,
      EMPLOYER_WEB_ORIGIN: WEB,
      EMPLOYER_AUTH_PROVIDER: 'fake',
      EMPLOYER_AUTH_KEY: randomBytes(32).toString('hex'),
    });
    const { deps, data, kv } = composeEmployer({ ...cfg, DATABASE_URL });
    const { provider } = deps.auth;
    if (!(provider instanceof FakeProvider))
      throw new Error('the sign-in provider is not the fake');
    const person = { id: sub, email: EMAIL, emailVerified: true };
    provider.registerUser(person);
    provider.script('owner', {
      user: person,
      authMethod: 'google',
    });
    const api = await buildEmployerApp(deps, { routes: employerRoutes });
    undo.unshift(async () => {
      await api.close();
      await kv.close();
      await data.close();
    });
    await api.listen({ host: '127.0.0.1', port: API_PORT });

    const listing = await loginDatabase(tdb, 'listing');
    const vectors = questionVectors(strangers());
    tick = () =>
      runListingTick({
        traceId: () => 'c'.repeat(32),
        withTx: (fn) => withListingTx(listing, fn),
        vectors,
      });

    // The production build, so the page runs under the policy it is deployed with.
    const build = spawnSync('pnpm', ['exec', 'next', 'build', '--webpack'], {
      cwd: APP,
      env: { ...process.env, ...APP_ENV, NODE_ENV: 'production' },
      encoding: 'utf8',
    });
    if (build.status !== 0) throw new Error(`next build failed: ${build.stdout}${build.stderr}`);
    undo.push(() => rm(join(APP, APP_ENV.NEXT_DIST_DIR), { recursive: true, force: true }));
    const child = launch(
      {
        name: 'employer',
        command: [
          'pnpm',
          '--filter',
          '@autopilot/employer',
          'exec',
          'next',
          'start',
          '-p',
          String(WEB_PORT),
        ],
        env: APP_ENV,
        ready: `${WEB}/healthz`,
        stage: 1,
      },
      (_name, line) => logs.push(line),
    );
    web = child;
    await waitReady(`${WEB}/healthz`, child, 180_000);
    browser = await chromium.launch();
    undo.unshift(() => browser.close());
    page = await browser.newPage();
    page.setDefaultTimeout(30_000);
    await page.route(
      (u) => u.origin !== WEB,
      async (route) => {
        problems.push(`asked for ${route.request().url()}`);
        await route.abort();
      },
    );
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
  }, 420_000);

  afterEach(async (t) => {
    if (t.task.result?.state !== 'fail') return;
    process.stdout.write(`[employer] ${logs.slice(-30).join('\n[employer] ')}\n`);
    process.stdout.write(`[browser] ${problems.join('\n[browser] ')}\n`);
    process.stdout.write(`[page] ${page.url()}\n${await page.innerText('body').catch(() => '')}\n`);
  });
  afterAll(async () => {
    if (web?.pid !== undefined && web.exitCode === null) {
      const gone = new Promise((r) => web?.once('exit', r));
      process.kill(-web.pid, 'SIGTERM');
      await gone;
    }
    for (const step of undo) await step();
  }, 60_000);

  /** The page's script runs: React marks the elements it took over. Step 1 shows a click before that. */
  const alive = () =>
    page.waitForFunction(() => {
      const form = [...document.querySelectorAll('form, select')].at(-1);
      return form !== undefined && Object.keys(form).some((k) => k.startsWith('__reactProps'));
    });
  const saved = () => page.getByRole('status').filter({ hasText: 'Saved' }).first().waitFor();
  const openTab = (name: string) =>
    page.getByRole('navigation', { name: 'Job' }).getByRole('link', { name }).click();
  const addFromList = async (label: string) => {
    await page.getByLabel('From our list').selectOption({ label });
    await page.getByRole('button', { name: 'Add from our list' }).click();
  };

  it('1. signs in and starts a draft from its title', async () => {
    // The fake provider's address is not one the app may send a browser to, so this step is by hand.
    const jar = new Map<string, string>();
    const started = await fetch(`http://127.0.0.1:${String(API_PORT)}/v1/employer/auth/sign-in`);
    absorb(jar, started);
    const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
    const state = new URL(authorizationUrl).searchParams.get('state') ?? '';
    // A browser takes a `__Host-` cookie from an https address only; localhost counts as safe later.
    const url = WEB.replace('http:', 'https:');
    await page
      .context()
      .addCookies([...jar].map(([name, value]) => ({ name, value, url, secure: true })));
    await page.goto(`${WEB}/auth/callback?code=owner&state=${encodeURIComponent(state)}`);
    await page.getByRole('link', { name: 'Acme' }).click();
    await page.getByLabel('Job title').fill('Backend engineer');
    await page.getByRole('button', { name: 'Write a job' }).click();
    await page.getByRole('heading', { name: 'Backend engineer' }).waitFor();
    expect(page.url()).toContain(`/orgs/${org}/jobs/`);
  });

  it('2. saves the details; a refused save keeps what was typed', async () => {
    const text = 'Build and run our payments service with a small team.';
    await alive();
    await page.getByLabel('Description').fill(text);
    await page.getByLabel('Find a city').fill('Aus');
    await page.getByRole('button', { name: 'Search' }).click();
    await page.getByRole('button', { name: 'Add Austin, TX' }).click();
    await page.getByLabel('From', { exact: true }).fill('150000');
    await page.getByLabel('To', { exact: true }).fill('120000');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('alert').first().waitFor();
    expect(await page.getByLabel('Description').inputValue()).toBe(text);
    await page.getByLabel('From', { exact: true }).fill('120000');
    await page.getByLabel('To', { exact: true }).fill('150000');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await saved();
  });

  it('3. builds the form: three questions from the list, one of its own and the voluntary block', async () => {
    await openTab('Application form');
    await page.getByRole('heading', { name: 'Add a question' }).waitFor();
    await alive();
    const options = await page.getByLabel('From our list').locator('option').allInnerTexts();
    expect(options.length).toBeGreaterThan(3);
    for (const label of options.slice(0, 3)) await addFromList(label);
    await page.getByRole('button', { name: 'Write your own' }).click();
    const own = page.getByLabel('Your question');
    await own.fill('How old are you?');
    await page.getByRole('checkbox').last().check();
    await page.getByRole('button', { name: 'Save the form' }).click();
    // AC 2: refused where it stands, and nothing is stored.
    await page.getByRole('alert').first().waitFor();
    const stored = await tdb.pool.query('SELECT 1 FROM employer_form_drafts WHERE org_id = $1', [
      org,
    ]);
    expect(stored.rowCount).toBe(0);
    await own.fill('Which of our services would you change first?');
    await page.getByRole('button', { name: 'Save the form' }).click();
    await saved();
  });

  it('4. previews and publishes; the job is listed once our checks pass', async () => {
    await openTab('Preview and publish');
    await page.getByText('Which of our services would you change first?').waitFor();
    await page.getByRole('button', { name: 'Publish the job' }).click();
    await page.getByText('Being checked', { exact: true }).waitFor();
    expect((await tick()).listed).toBe(1);
    await page.reload();
    await page.getByText('Live', { exact: true }).waitFor();
    const copy = await tdb.pool.query(
      `SELECT title FROM jobs WHERE source_tier = 'employer_posted' AND closed_at IS NULL`,
    );
    expect(copy.rows).toEqual([{ title: 'Backend engineer' }]);
  });

  it('5. a changed form is version 2, and version 1 still reads as it was (AC 3)', async () => {
    await openTab('Application form');
    await page.getByRole('heading', { name: 'Add a question' }).waitFor();
    await alive();
    await page.getByLabel('Your question').fill('What would you build first?');
    await page.getByRole('button', { name: 'Save the form' }).click();
    await saved();
    await openTab('Preview and publish');
    await page.getByRole('button', { name: 'Publish the changes' }).click();
    await page.getByText('Being checked', { exact: true }).waitFor();
    expect((await tick()).listed).toBe(1);
    await openTab('Versions');
    await page.getByRole('link', { name: 'Version 2' }).waitFor();
    await page.getByRole('link', { name: 'Version 1' }).click();
    await page.getByText('Which of our services would you change first?').waitFor();
    expect(await page.getByText('What would you build first?').count()).toBe(0);
  });

  it('6. signs out with the button on every page', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('link', { name: 'Sign in' }).waitFor();
    await page.goto(`${WEB}/orgs/${org}/jobs`);
    expect(new URL(page.url()).pathname).toBe('/sign-in');
  });

  it('7. no page asked for another host, broke its content policy or threw', () => {
    expect(problems).toEqual([]);
  });
});
