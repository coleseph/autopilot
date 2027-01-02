/**
 * T-754 part 4: one press of "Fill this step", in the background, against a fake browser and API.
 * The permission is checked before every injection, the address comes from the browser, and no
 * request carries anything the page says.
 */
import { describe, expect, it } from 'vitest';
import { EXT_ID } from '../test-helpers.js';
import { createStepFill } from './controller.js';
import {
  FILL_OK,
  PANEL,
  PLAN_OK,
  SAVED_KEY,
  fakeApi,
  fakeStepChrome,
  playing,
  type TabScript,
  APP_ORIGIN,
} from './test-helpers.js';

const panel = { id: EXT_ID, url: PANEL };

function rig(script: TabScript = playing(), over: Parameters<typeof fakeApi>[0] = {}) {
  const c = fakeStepChrome(script);
  const a = fakeApi(over);
  const step = createStepFill({
    chrome: c.chrome,
    api: a.api,
    target: 'test',
    now: () => 1000,
    appOrigin: APP_ORIGIN,
    openTab: c.openTab,
  });
  const send = (msg: object) => step.handle(msg, panel);
  return { ...c, ...a, step, send };
}

describe('T-754 AC 6: the site permission guards every injection', () => {
  it('asks for the page host and injects nothing while the site is not granted', async () => {
    const r = rig();
    r.granted.clear();
    expect(await r.send({ type: 'step.state', tabId: 7 })).toEqual({
      kind: 'ask',
      system: 'smartrecruiters',
      origins: ['http://127.0.0.1/*'],
    });
    // activeTab shows the address, but without the site's own permission nothing is opened or run.
    expect(await r.send({ type: 'step.press', tabId: 7 })).toEqual({
      ok: false,
      reason: 'no_permission',
    });
    expect(r.injected).toEqual([]);
    expect(r.ids()).toEqual([]);
  });

  it('checks the permission directly before the injection, files only, top frame, isolated world', async () => {
    const r = rig();
    const reply = await r.send({ type: 'step.press', tabId: 7 });
    expect(reply).toMatchObject({ ok: true, status: 'filled' });
    const at = r.events.findIndex((e) => e.startsWith('inject:'));
    expect(r.events[at - 1]).toBe('contains:http://127.0.0.1/*');
    expect(r.events[at]).toBe('inject:step/fixture.js:ISOLATED:0');
  });

  it('a site taken away between open and the injection injects nothing', async () => {
    let calls = 0;
    const r = rig();
    const contains = r.chrome.permissions.contains.bind(r.chrome.permissions);
    (r.chrome.permissions as { contains: typeof contains }).contains = (p) => {
      calls += 1;
      return calls === 1 ? contains(p) : Promise.resolve(false);
    };
    expect(await r.send({ type: 'step.press', tabId: 7 })).toEqual({
      ok: false,
      reason: 'no_permission',
    });
    expect(r.injected).toEqual([]);
  });

  it('a page of a system we do not fill yet is told apart, and gets nothing', async () => {
    const r = rig();
    r.tab.url = 'https://apply.workable.com/acme/j/ABC123/apply';
    expect(await r.send({ type: 'step.state', tabId: 7 })).toEqual({
      kind: 'not_yet',
      system: 'workable',
    });
    expect(await r.send({ type: 'step.press', tabId: 7 })).toEqual({
      ok: false,
      reason: 'not_yet',
    });
    r.tab.url = 'https://boards.greenhouse.io/acme/jobs/1';
    expect(await r.send({ type: 'step.state', tabId: 7 })).toEqual({ kind: 'none' });
    expect(r.injected).toEqual([]);
  });

  it('a switch that is off refuses at open, before any script is injected', async () => {
    const r = rig(playing(), {
      'extension.step_fill_open': () => ({ allowed: false, reason: 'switch_off' }),
    });
    expect(await r.send({ type: 'step.press', tabId: 7 })).toEqual({
      ok: false,
      reason: 'switch_off',
    });
    expect(r.injected).toEqual([]);
  });
});

describe('T-754 D7: nothing the page says leaves the browser', () => {
  it('values carry our keys, saved keys the server gave, and the address the browser holds', async () => {
    const r = rig(
      playing({ ...PLAN_OK, questionKeys: [SAVED_KEY, 'q1:text:a key the server never gave:-'] }),
    );
    await r.send({ type: 'step.press', tabId: 7 });
    const values = r.calls.find((c) => c.id === 'extension.step_fill_values');
    expect(values?.args).toEqual({
      body: {
        sessionId: expect.any(String) as string,
        url: 'http://127.0.0.1/step-fixture/FixtureCo/123',
        answerKeys: ['contact.first_name'],
        questionKeys: [SAVED_KEY],
      },
    });
    // The label of the person's field went to the panel's reply only.
    for (const c of r.calls) expect(JSON.stringify(c.args)).not.toContain('secret question');
  });

  it('the counts go to result, and no sensitive key is reported', async () => {
    const r = rig();
    const reply = await r.send({ type: 'step.press', tabId: 7 });
    expect(reply).toMatchObject({ yours: [{ label: 'Your secret question' }] });
    const result = r.calls.find((c) => c.id === 'extension.step_fill_result');
    expect(result?.args).toMatchObject({
      body: { filled: 2, hadValue: 1, yours: 1, neverFilled: 1, s3Keys: [] },
    });
  });

  it('a reply from the page that breaks the shape is no answer', async () => {
    const r = rig(playing({ ...PLAN_OK, label: 'extra' }));
    expect(await r.send({ type: 'step.press', tabId: 7 })).toEqual({
      ok: false,
      reason: 'page_gone',
    });
    expect(r.ids()).toEqual(['extension.step_fill_open']);
  });
});

describe('T-754 D12: the script checks where it landed', () => {
  it('a tab that moved to another tenant before the plan gets no values', async () => {
    const r = rig(playing({ ok: false, reason: 'wrong_place' }));
    expect(await r.send({ type: 'step.press', tabId: 7 })).toEqual({
      ok: false,
      reason: 'wrong_place',
    });
    // The old session ends there, so a new job in this tab can open its own (Security, point 4).
    expect(r.ids()).toEqual(['extension.step_fill_open', 'extension.step_fill_ended']);
    expect(await r.step.sessions.get(7)).toBeNull();
  });

  it('an address that changes while the server answers: the fill refuses and nothing is kept', async () => {
    const r = rig(playing(PLAN_OK, { ...FILL_OK, status: 'wrong_place' }));
    expect(await r.send({ type: 'step.press', tabId: 7 })).toEqual({
      ok: false,
      reason: 'wrong_place',
    });
    expect(await r.send({ type: 'step.state', tabId: 7 })).toMatchObject({ watching: false });
  });
});

describe('T-754 section 3: the notice and the end of filling after a check', () => {
  it('the notice comes before the first fill, and reading it fills', async () => {
    const r = rig(playing(), {
      'extension.step_fill_open': () => ({
        allowed: true,
        sessionId: '0190a0b0-0000-7000-8000-0000000054a1',
        applicationId: '0190a0b0-0000-7000-8000-0000000054a2',
        system: 'smartrecruiters',
        tenant: 'FixtureCo',
        jobRef: '123',
        notice: { version: 'fill-notice-v1', seen: false },
        savedQuestionKeys: [],
      }),
    });
    expect(await r.send({ type: 'step.press', tabId: 7 })).toEqual({ ok: false, reason: 'notice' });
    expect(r.injected).toEqual([]);
    expect(await r.send({ type: 'step.notice', tabId: 7 })).toMatchObject({ ok: true });
    expect(r.ids()).toContain('extension.step_fill_notice');
    const notice = r.calls.find((c) => c.id === 'extension.step_fill_notice');
    expect(notice?.args).toEqual({
      body: { system: 'smartrecruiters', version: 'fill-notice-v1' },
    });
  });

  it('a check on the page ends the session on the server', async () => {
    const r = rig(playing({ ok: false, reason: 'check' }));
    expect(await r.send({ type: 'step.press', tabId: 7 })).toEqual({ ok: false, reason: 'check' });
    const ended = r.calls.find((c) => c.id === 'extension.step_fill_ended');
    expect(ended?.args).toMatchObject({ body: { reason: 'check' } });
  });

  it('check_seen from the server ends it too, and the press injects nothing more', async () => {
    const r = rig(playing(), {
      'extension.step_fill_values': () => ({ allowed: false, reason: 'check_seen' }),
    });
    expect(await r.send({ type: 'step.press', tabId: 7 })).toEqual({
      ok: false,
      reason: 'check_seen',
    });
    expect(r.events.filter((e) => e === 'message:step.fill')).toEqual([]);
  });
});

describe('T-754 part 4: what the background accepts', () => {
  it('refuses a step message from a foreign sender or an unknown page', async () => {
    const r = rig();
    expect(await r.step.handle({ type: 'step.press', tabId: 7 }, { id: 'other', url: PANEL })).toBe(
      null,
    );
    expect(
      await r.step.handle({ type: 'step.press', tabId: 7 }, { id: EXT_ID, url: 'https://x.test/' }),
    ).toEqual({ error: 'rejected' });
    expect(await r.step.handle({ type: 'panel.state' }, panel)).toBe(null);
    expect(await r.step.handle({ type: 'step.press', tabId: 7, extra: 1 }, panel)).toEqual({
      error: 'rejected',
    });
  });
});
