/**
 * Interview queue (T-506) and interview practice (T-602).
 * Moved out of shell.test.ts unchanged (T-720 follow-up); the build and server helpers are in
 * support/harness.ts.
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIXTURE_PREP_PACK } from '../src/interviews/fixture.js';
import { settled, startDefaultServer } from './support/harness.js';

let browser: Browser;
let base = '';
let server: ChildProcess;

beforeAll(async () => {
  const app = await startDefaultServer();
  base = app.base;
  server = app.server;
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
  server.kill();
});

describe('interview queue (T-506)', () => {
  it('shows the three buckets, links only verified senders, and has no axe violations', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/interviews`);
    await page.locator('h1').waitFor();
    for (const h of [/Ready to schedule/, /Upcoming/, /Follow-ups/])
      expect(await page.getByRole('heading', { name: h }).count()).toBe(1);
    const links = await page.locator('main a[target="_blank"]').count();
    expect(links).toBe(3);
    expect(await page.locator('main').innerText()).toContain('could not verify the sender');
    const results = await new AxeBuilder({ page: await settled(page) })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await page.close();
  });

  it('prep pack (T-601): every tab renders with no axe violations, and the queue links to it', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/interviews`);
    await page.locator('h1').waitFor();
    // T-847 AC 4: each item names its one next step and opens the one page of that interview.
    expect(await page.getByRole('link', { name: /Interview: / }).count()).toBe(5);
    expect(
      await page.getByRole('link', { name: /Interview request: Say which application/ }).count(),
    ).toBe(1);
    const prep = `${base}/interviews/${FIXTURE_PREP_PACK.itemId}`;
    const axe = async () =>
      (
        await new AxeBuilder({ page: await settled(page) })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
          .analyze()
      ).violations.map((v) => `${v.id}: ${v.help}`);
    const expected: Record<string, string> = {
      questions: 'Stories to use: Checkout latency',
      stories: 'Your words',
      gaps: 'The posting asks for Terraform',
      ask: 'How does the team handle on-call?',
      company: 'The platform team runs Go services on Postgres and Kafka. [1][2]',
    };
    for (const [tab, text] of Object.entries(expected)) {
      await page.goto(`${prep}?tab=${tab}`);
      await page.locator('h1').waitFor();
      expect(
        await page
          .locator('nav[aria-label="Prep sections"] [aria-current="page"]')
          .getAttribute('href'),
      ).toBe(`/interviews/${FIXTURE_PREP_PACK.itemId}?tab=${tab}`);
      expect(await page.locator('main').innerText()).toContain(text);
      expect(await axe(), tab).toEqual([]);
    }
    expect(await page.getByRole('button', { name: 'Rebuild for this stage' }).isEnabled()).toBe(
      true,
    );
    await page.close();
  });

  it('prep pack (T-720): a refused rebuild shows beside the form, with no redirect and no query string', async () => {
    const page = await (await browser.newContext()).newPage();
    const prep = `${base}/interviews/${FIXTURE_PREP_PACK.itemId}`;
    await page.goto(prep);
    await page.locator('h1').waitFor();
    await page.getByRole('button', { name: 'Rebuild for this stage' }).click();
    await page
      .getByText('Interview prep is not available right now. Nothing was changed.')
      .first()
      .waitFor();
    expect(page.url()).toBe(prep);
    expect(await page.getByRole('button', { name: 'Rebuild for this stage' }).isEnabled()).toBe(
      true,
    );
    await page.close();
  });

  it('prep pack (T-720): a story edit that is too short is refused inline and axe stays clean', async () => {
    const page = await (await browser.newContext()).newPage();
    const prep = `${base}/interviews/${FIXTURE_PREP_PACK.itemId}?tab=stories`;
    await page.goto(prep);
    await page.locator('h1').waitFor();
    await page.getByText('Edit in your words').first().click();
    await page.getByLabel('Title').first().fill('ab');
    await page.getByRole('button', { name: 'Save my words' }).first().click();
    await page
      .getByText('That could not be saved. Check the text and try again.')
      .first()
      .waitFor();
    expect(page.url()).toBe(prep);
    const results = await new AxeBuilder({ page: await settled(page) })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await page.close();
  });

  it('prep pack (T-601): rebuilding is disabled while a build runs; an unknown id shows not found', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/interviews/60000000-0000-4000-8000-000000000002`);
    await page.locator('h1').waitFor();
    expect(await page.locator('main').innerText()).toContain('being rebuilt');
    expect(await page.getByRole('button', { name: 'Rebuilding…' }).isDisabled()).toBe(true);
    // The app layout streams, so the status is already sent; the not-found page is what shows.
    await page.goto(`${base}/interviews/60000000-0000-4000-8000-000000000099`);
    await page.getByText('Page not found').waitFor();
    await page.close();
  });

  it('T-845: the kind pack shows what to expect, a plan, the rights for a recorded step, and a kind picker; axe clean', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/interviews/60000000-0000-4000-8000-000000000004`);
    await page.getByRole('heading', { name: 'Recorded one-way video' }).waitFor();
    const text = await page.locator('main').innerText();
    expect(text).toContain('We guessed this kind from the invitation');
    expect(text).toContain('Your 7-day plan');
    expect(text).toContain('Is there another way to take this step if I need one?');
    expect(text).toContain('Autopilot never answers an assessment or an interview for you');
    expect(await page.getByLabel('Kind of interview').inputValue()).toBe('one_way_video');
    const results = await new AxeBuilder({ page: await settled(page) })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await page.goto(`${base}/interviews/60000000-0000-4000-8000-000000000002`);
    await page.getByRole('heading', { name: 'What kind of interview is it?' }).waitFor();
    await page.close();
  });

  it('T-847 AC 1: an unlinked interview asks which application it is; AC 4: the old prep address opens the interview', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/interviews/60000000-0000-4000-8000-000000000006`);
    await page.getByRole('heading', { name: 'Which application is this?' }).waitFor();
    expect(
      await page.getByRole('button', { name: 'Link and start my prep pack' }).isEnabled(),
    ).toBe(true);
    const results = await new AxeBuilder({ page: await settled(page) })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await page.goto(`${base}/interviews/${FIXTURE_PREP_PACK.itemId}/prep?tab=gaps`);
    await page.locator('h1').waitFor();
    expect(new URL(page.url()).pathname).toBe(`/interviews/${FIXTURE_PREP_PACK.itemId}`);
    expect(new URL(page.url()).search).toBe('?tab=gaps');
    await page.close();
  });
});

describe('interview practice (T-602 part 4)', () => {
  const axeAll = async (page: Awaited<ReturnType<Browser['newPage']>>) =>
    (
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('lists questions, scores a typed answer with highlighted quotes, deletes it, and never asks for the mic (AC 3, AC 4)', async () => {
    const context = await browser.newContext();
    const prompts: string[] = [];
    await context.exposeBinding('__micAsked', (_s, name: string) => void prompts.push(name));
    await context.addInitScript(() => {
      const md = navigator.mediaDevices as MediaDevices | undefined;
      if (md)
        md.getUserMedia = () => {
          (window as unknown as { __micAsked(n: string): unknown }).__micAsked('getUserMedia');
          return Promise.reject(new DOMException('blocked', 'NotAllowedError'));
        };
    });
    const page = await context.newPage();
    await page.goto(`${base}/interviews/practice`);
    await page.locator('h1').waitFor();
    expect(await page.getByRole('button', { name: 'Practice this question' }).count()).toBe(3);
    expect(await axeAll(page)).toEqual([]);

    await page.getByRole('button', { name: 'Practice this question' }).first().click();
    await page.waitForURL(/\/interviews\/practice\/[0-9a-f-]{36}$/);
    await page.getByLabel('Your answer').waitFor();
    await page.waitForFunction(() => document.title !== ''); // metadata streams after the shell
    expect(await axeAll(page)).toEqual([]);

    // Too short: a clear error, nothing scored.
    await page.getByLabel('Your answer').fill('Too short.');
    await page.getByRole('button', { name: 'Get feedback' }).click();
    await page.locator('main [role="alert"]').waitFor();
    expect(await page.locator('main [role="alert"]').innerText()).toContain('at least 15 words');

    const answer =
      'On my last team I disagreed with a teammate about the rollout plan so I wrote down both options and we tested them together and chose the safer one and errors fell by forty percent.';
    await page.getByLabel('Your answer').fill(answer);
    await page.getByRole('button', { name: 'Get feedback' }).click();
    await page.getByRole('heading', { name: 'Your feedback' }).waitFor();
    await page.waitForFunction(() => document.title !== '');
    expect(await page.locator('mark').count()).toBe(1);
    expect(await page.locator('[data-testid="transcript"]').innerText()).toBe(answer);
    expect(await axeAll(page)).toEqual([]);

    await page.getByRole('button', { name: 'Delete this practice' }).click();
    await page.waitForURL(/\/interviews\/practice\?notice=deleted/);
    expect(
      await page.locator('main [role="status"]', { hasText: 'deleted' }).innerText(),
    ).toContain('deleted');
    expect(prompts).toEqual([]);
    await page.close();
    await context.close();
  });

  it('voice: consent first, the mic opens only on Start, replay, send, and Type instead stays (AC 4, AC 5)', async () => {
    const context = await browser.newContext();
    const prompts: string[] = [];
    await context.exposeBinding('__micAsked', (_s, name: string) => void prompts.push(name));
    await context.addInitScript(() => {
      const stream = { getTracks: () => [{ stop: () => undefined }] };
      const md = navigator.mediaDevices as MediaDevices | undefined;
      if (md)
        md.getUserMedia = () => {
          (window as unknown as { __micAsked(n: string): unknown }).__micAsked('getUserMedia');
          return Promise.resolve(stream as unknown as MediaStream);
        };
      class FakeRecorder {
        static isTypeSupported = () => true;
        state = 'inactive';
        mimeType = 'audio/webm;codecs=opus';
        stream = stream;
        ondataavailable: ((e: { data: Blob }) => void) | null = null;
        onstop: (() => void) | null = null;
        start() {
          this.state = 'recording';
        }
        stop() {
          this.state = 'inactive';
          this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])]) });
          this.onstop?.();
        }
      }
      (window as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder;
    });
    const page = await context.newPage();
    await page.goto(`${base}/interviews/practice`);
    await page.getByRole('button', { name: 'Allow voice practice' }).waitFor();
    expect(await page.locator('main').innerText()).toContain('deleted after transcription');
    expect(await page.getByRole('button', { name: 'Answer out loud' }).count()).toBe(0);
    expect(await axeAll(page)).toEqual([]);

    await page.getByRole('button', { name: 'Allow voice practice' }).click();
    await page.getByRole('button', { name: 'Switch voice practice off' }).waitFor();
    await page.getByRole('button', { name: 'Answer out loud' }).first().click();
    await page.waitForURL(/\/interviews\/practice\/[0-9a-f-]{36}$/);
    await page.getByRole('button', { name: 'Start recording' }).waitFor();
    await page.waitForFunction(() => document.title !== '');
    expect(prompts).toEqual([]);
    expect(await page.getByRole('button', { name: 'Type instead' }).count()).toBe(1);
    expect(await axeAll(page)).toEqual([]);

    await page.getByRole('button', { name: 'Start recording' }).click();
    await page.getByRole('button', { name: 'Stop recording' }).waitFor();
    expect(prompts).toEqual(['getUserMedia']);
    await page.getByRole('button', { name: 'Stop recording' }).click();
    await page.getByLabel('Your recording').waitFor();
    expect(await axeAll(page)).toEqual([]);
    await page.getByRole('button', { name: 'Get feedback' }).click();
    await page.waitForFunction(() => document.body.innerText.includes('Scoring your answer'));
    await page.close();

    // Type instead: a typed session for the same question, and the voice one is gone.
    const other = await context.newPage();
    await other.goto(`${base}/interviews/practice`);
    await other.getByRole('button', { name: 'Answer out loud' }).nth(1).click();
    await other.getByRole('button', { name: 'Type instead' }).click();
    await other.getByLabel('Your answer').waitFor();
    await other.close();
    await context.close();
  });

  it('an unknown session id shows not found', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/interviews/practice/018f0000-0000-7000-8000-00000000ffff`);
    await page.locator('h1, h2').first().waitFor();
    expect(await page.locator('main').innerText()).toContain('Page not found');
    await page.close();
  });
});

describe('introduce yourself (T-846)', () => {
  const axeAll = async (page: Awaited<ReturnType<Browser['newPage']>>) =>
    (
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('builds an answer, edits it into a new version, and practises it against the clock (AC 1, AC 2, AC 3)', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/interviews/introduce`);
    await page.locator('h1').waitFor();
    expect(await axeAll(page)).toEqual([]);

    // A reason is never written for the person: without their words a gap is refused, and it says so.
    await page.getByLabel('Which answer').selectOption('gap');
    await page.getByRole('button', { name: 'Write it' }).click();
    await page.getByText('For this one we need your own words').waitFor();

    // With their words, the answer carries them as typed.
    await page.getByLabel('Which answer').selectOption('intro_30');
    await page.getByLabel('Keep it under this name').fill('product roles');
    await page.getByLabel(/In your own words/).fill('I like building things people use.');
    await page.getByRole('button', { name: 'Write it' }).click();
    const text = page.locator('[data-testid="intro-text"]').first();
    await text.waitFor();
    expect(await text.innerText()).toContain('I like building things people use.');
    expect(await axeAll(page)).toEqual([]);

    // Editing keeps the old version and adds the person's own text.
    await page
      .getByLabel('Edit the words')
      .first()
      .fill('I build payments systems. That is my work.');
    await page.getByRole('button', { name: 'Save my edit' }).first().click();
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="intro-version"]').length === 2,
    );
    expect(await page.getByText('Your edit').count()).toBe(1);

    // The timer compares a spoken run with the target for the kind.
    await page.getByRole('button', { name: 'Practise out loud' }).first().click();
    await page.getByRole('button', { name: 'Stop' }).first().click();
    await page
      .getByRole('status')
      .filter({ hasText: /short|long|On time/ })
      .first()
      .waitFor();

    // Practising with feedback starts a session on the existing practice screen (same rubric).
    await page.getByRole('button', { name: 'Practise with feedback' }).first().click();
    await page.waitForURL(/\/interviews\/practice\/[^/]+$/u);
    await page.close();
  });
});
