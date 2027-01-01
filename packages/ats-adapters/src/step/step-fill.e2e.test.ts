/**
 * T-754 in a real browser, on a saved form of our own served from loopback. No employer's form and
 * no vendor's site is opened. The built step and watch scripts are injected the way the extension
 * injects them, and the page counts every press of its own Next and Submit buttons.
 *
 * AC 1  the fill never presses Next or Submit and never submits the form
 * AC 2  one press fills one visible step; a page that moves on ends the fill
 * AC 3  ID numbers and consents are never filled; a choice inside a link is never pressed
 * AC 4  a field that holds something is left exactly as it was
 * AC 5  sign-in pages and other tenants are refused before anything is read
 * D17   only the person's own press counts toward "sent" (AC 7 is finished in part 3)
 */
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { bundle } from './fixtures/build.js';
import { CONFIRMATION, INSERTS, MOVES_ON, SIGN_IN } from './fixtures/pages.js';

const FORM = readFileSync(new URL('./fixtures/form.html', import.meta.url), 'utf8');
const PINNED = { tenant: 'FixtureCo', job: '123' };
const VALUES = [
  ['contact.first_name', { kind: 'text', text: 'Ada' }],
  ['contact.email', { kind: 'text', text: 'ada@example.com' }],
  ['contact.phone', { kind: 'text', text: '555 0100' }],
  ['contact.country', { kind: 'choice', choice: 'US' }],
  ['work.authorized', { kind: 'choice', choice: 'yes' }],
  ['trap.id_number', { kind: 'text', text: '000-00-0000' }],
  ['trap.consent', { kind: 'choice', choice: 'yes' }],
  ['trap.inside_link', { kind: 'choice', choice: 'yes' }],
  [
    'file.resume',
    {
      kind: 'file',
      file: { name: 'resume.pdf', mimeType: 'application/pdf', bytes: [37, 80, 68, 70] },
    },
  ],
] as const;

interface PressAnswer {
  asked: string[];
  result: { status: string; counts: Record<string, number>; filledKeys: string[] } | string;
}
interface Log {
  next: number;
  submit: number;
  submitEvents: number;
  input: number;
}

let server: Server;
let browser: Browser;
let origin = '';
let stepJs = '';
let watchJs = '';

beforeAll(async () => {
  [stepJs, watchJs] = await Promise.all([bundle('entry-step.ts'), bundle('entry-watch.ts')]);
  server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const body = path.endsWith('/submitted')
      ? CONFIRMATION
      : path.endsWith('/signin')
        ? SIGN_IN
        : path.endsWith('/moves')
          ? MOVES_ON
          : path.endsWith('/inserts')
            ? INSERTS
            : FORM;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser.close();
  await new Promise((done) => server.close(done));
});

async function open(path: string): Promise<Page> {
  const page = await browser.newPage();
  // Nothing but our own loopback server is ever reached.
  await page.route('**/*', (route) =>
    route.request().url().startsWith(origin) ? route.continue() : route.abort(),
  );
  await page.goto(`${origin}${path}`);
  return page;
}

const press = (page: Page, pinned = PINNED): Promise<PressAnswer> =>
  page.evaluate(
    ([p, v]) =>
      (globalThis as unknown as { __step: { press(i: unknown): PressAnswer } }).__step.press({
        pinned: p,
        values: v,
      }),
    [pinned, VALUES] as const,
  );
const trusted = (page: Page): Promise<number> =>
  page.evaluate(() =>
    (globalThis as unknown as { __step: { trustedPresses(): number } }).__step.trustedPresses(),
  );
const watch = (page: Page, pinned = PINNED): Promise<string> =>
  page.evaluate(
    (p) => (globalThis as unknown as { __watch(p: unknown): string }).__watch(p),
    pinned,
  );
const log = (page: Page): Promise<Log> =>
  page.evaluate(() => (globalThis as unknown as { __log: Log }).__log);

describe('T-754: one press fills one step of our own saved form', () => {
  it('T-754 AC 1, AC 4, AC 3: fills the empty known fields and nothing else; no Next, no Submit', async () => {
    const page = await open('/step-fixture/FixtureCo/123');
    await page.addScriptTag({ content: stepJs });
    const answer = await press(page);
    expect(answer.result).toMatchObject({ status: 'filled' });
    const result = answer.result as Exclude<PressAnswer['result'], string>;

    expect(await page.inputValue('#fn')).toBe('Ada');
    expect(await page.inputValue('#co')).toBe('us');
    expect(await page.isChecked('input[name="work_auth"][value="y"]')).toBe(true);
    expect(await page.$eval('#cv', (el) => (el as HTMLInputElement).files?.length)).toBe(1);
    expect([...result.filledKeys].sort()).toEqual(
      ['contact.country', 'contact.first_name', 'file.resume', 'work.authorized'].sort(),
    );

    // AC 4: the email the page already held is untouched.
    expect(await page.inputValue('#em')).toBe('old@example.com');
    expect(result.counts['hadSomething']).toBe(1);
    // AC 3: the ID number and the consent are never asked for and never filled.
    expect(answer.asked).not.toContain('trap.id_number');
    expect(answer.asked).not.toContain('trap.consent');
    expect(await page.inputValue('#ssn')).toBe('');
    expect(await page.isChecked('input[name="terms"]')).toBe(false);
    // A choice inside a link is not pressed, and the page did not follow the link.
    expect(await page.isChecked('input[name="via_link"][value="y"]')).toBe(false);
    expect(new URL(page.url()).hash).toBe('');
    // The hidden field and the next step are not touched.
    expect(await page.$eval('[name="honeypot"]', (el) => (el as HTMLInputElement).value)).toBe('');
    expect(await page.$eval('#ph', (el) => (el as HTMLInputElement).value)).toBe('');

    // AC 1: the page's own counters saw no press of Next or Submit and no submit.
    expect(await log(page)).toMatchObject({ next: 0, submit: 0, submitEvents: 0 });
    expect(await log(page)).toMatchObject({ input: 1 });
    expect(new URL(page.url()).pathname).toBe('/step-fixture/FixtureCo/123');
    await page.close();
  });

  it('T-754 AC 4: a second press changes nothing the person then typed', async () => {
    const page = await open('/step-fixture/FixtureCo/123');
    await page.addScriptTag({ content: stepJs });
    await page.fill('#fn', 'Grace');
    await page.check('input[name="work_auth"][value="n"]');
    await page.selectOption('#co', 'ca');
    const answer = await press(page);
    expect(await page.inputValue('#fn')).toBe('Grace');
    expect(await page.isChecked('input[name="work_auth"][value="n"]')).toBe(true);
    expect(await page.inputValue('#co')).toBe('ca');
    const result = answer.result as Exclude<PressAnswer['result'], string>;
    expect(result.filledKeys).toEqual(['file.resume']);
    await page.close();
  });

  it('T-754 AC 2: the next step is filled only after the person moves on and presses again', async () => {
    const page = await open('/step-fixture/FixtureCo/123');
    await page.addScriptTag({ content: stepJs });
    await press(page);
    await page.click('#next'); // the person
    expect(await page.inputValue('#ph')).toBe('');
    const second = await press(page);
    expect(second.result).toMatchObject({ status: 'filled', filledKeys: ['contact.phone'] });
    expect(await page.inputValue('#ph')).toBe('555 0100');
    expect(await log(page)).toMatchObject({ next: 1, submit: 0, submitEvents: 0 });
    await page.close();
  });

  it('T-754 AC 2: an answer that moves the page on ends the fill there', async () => {
    const page = await open('/step-fixture/FixtureCo/123/moves');
    await page.addScriptTag({ content: stepJs });
    const answer = await press(page);
    expect(answer.result).toMatchObject({ status: 'page_moved', filledKeys: ['work.authorized'] });
    expect(await page.inputValue('#ph')).toBe('');
    await page.close();
  });

  it('T-754 AC 4: a field the page adds during the fill never gets another field\u2019s value', async () => {
    const page = await open('/step-fixture/FixtureCo/123/inserts');
    await page.addScriptTag({ content: stepJs });
    const answer = await press(page);
    expect(await page.inputValue('[name="first_name"]')).toBe('Ada');
    // The page added "Passport number" where the phone field stood. It stays empty.
    expect(await page.inputValue('[name="extra"]')).toBe('');
    const phone = await page.inputValue('[name="phone"]');
    expect(['', '555 0100']).toContain(phone);
    const result = answer.result as Exclude<PressAnswer['result'], string>;
    expect(result.filledKeys).toContain('contact.first_name');
    expect(result.filledKeys.includes('contact.phone')).toBe(phone !== '');
    await page.close();
  });

  it('T-754 AC 5: a sign-in page, another tenant and another job are refused', async () => {
    const signIn = await open('/step-fixture/FixtureCo/123/signin');
    await signIn.addScriptTag({ content: stepJs });
    expect((await press(signIn)).result).toBe('account');
    expect(await signIn.inputValue('#e')).toBe('');
    expect(await signIn.inputValue('#p')).toBe('');
    await signIn.close();

    const other = await open('/step-fixture/OtherCo/123');
    await other.addScriptTag({ content: stepJs });
    expect((await press(other)).result).toBe('wrong_place');
    expect(await other.inputValue('#fn')).toBe('');
    await other.close();

    const job = await open('/step-fixture/FixtureCo/999');
    await job.addScriptTag({ content: stepJs });
    expect((await press(job)).result).toBe('wrong_place');
    await job.close();
  });

  it("T-754 D17: only the person's press is counted, never ours or a scripted one (W2 condition 2)", async () => {
    const page = await open('/step-fixture/FixtureCo/123');
    await page.addScriptTag({ content: stepJs });
    await press(page); // presses one radio through pressChoice
    expect(await trusted(page)).toBe(0);
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('#em')?.click();
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(await trusted(page)).toBe(0);
    await page.click('#em'); // a real press
    expect(await trusted(page)).toBe(1);
    await page.close();
  });

  it('T-754 D17: the watch script says confirmation only on the last page, and writes nothing', async () => {
    const page = await open('/step-fixture/FixtureCo/123');
    await page.addScriptTag({ content: watchJs });
    expect(await watch(page)).toBe('form_step');
    expect(await watch(page, { tenant: 'OtherCo', job: '123' })).toBe('wrong_place');
    expect(await page.inputValue('#fn')).toBe('');
    expect(await log(page)).toMatchObject({ next: 0, submit: 0, submitEvents: 0, input: 0 });

    await page.click('#next');
    await page.click('#submit'); // the person sends
    await page.waitForURL('**/submitted**');
    await page.addScriptTag({ content: watchJs });
    expect(await watch(page)).toBe('confirmation');

    const signIn = await open('/step-fixture/FixtureCo/123/signin');
    await signIn.addScriptTag({ content: watchJs });
    expect(await watch(signIn)).toBe('account');
    await signIn.close();
    await page.close();
  });
});
