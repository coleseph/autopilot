/**
 * T-754 D16, D17 and section 3 step 7: after a fill, the session's tab is watched for the site's
 * last page, and every way a session ends is reported.
 */
import { describe, expect, it } from 'vitest';
import { EXT_ID } from '../test-helpers.js';
import { createStepFill } from './controller.js';
import { WATCH_FOR_MS } from './watch.js';
import {
  APP_ID,
  FORM_URL,
  PANEL,
  fakeApi,
  fakeStepChrome,
  flush,
  playing,
  APP_ORIGIN,
} from './test-helpers.js';

const panel = { id: EXT_ID, url: PANEL };
const fromPage = (tabId: number, url = FORM_URL, frameId = 0) => ({
  id: EXT_ID,
  url,
  frameId,
  tab: { id: tabId },
});

async function filled(kind = 'confirmation', over: Parameters<typeof fakeApi>[0] = {}) {
  let now = 1000;
  const c = fakeStepChrome(playing(undefined, undefined, kind));
  const a = fakeApi(over);
  const step = createStepFill({
    chrome: c.chrome,
    api: a.api,
    target: 'test',
    now: () => now,
    appOrigin: APP_ORIGIN,
    openTab: c.openTab,
  });
  await step.handle({ type: 'step.press', tabId: 7 }, panel);
  const load = async () => {
    for (const cb of c.listeners.updated) cb(7, { status: 'complete' });
    await flush();
    await flush();
  };
  return {
    ...c,
    ...a,
    step,
    load,
    later: (ms: number) => {
      now += ms;
    },
  };
}

const bodyOf = (r: { calls: { id: string; args: unknown }[] }, id: string) =>
  (r.calls.find((c) => c.id === id)?.args as { body?: unknown } | undefined)?.body;

describe('T-754 AC 7: confirmed only by the site’s last page after the person’s own press', () => {
  it('a confirmation after a trusted press is reported with it', async () => {
    const r = await filled();
    expect(await r.step.handle({ type: 'step.pressed' }, fromPage(7))).toEqual({ ok: true });
    await r.load();
    expect(bodyOf(r, 'extension.step_fill_confirmed')).toEqual({
      sessionId: expect.any(String) as string,
      url: FORM_URL,
      trustedPress: true,
    });
    expect(await r.step.handle({ type: 'step.state', tabId: 7 }, panel)).toMatchObject({
      watching: false,
    });
  });

  it('without a press it is reported as such, and the panel asks', async () => {
    const r = await filled('confirmation', {
      'extension.step_fill_confirmed': () => ({ state: 'approved', changed: false }),
    });
    await r.load();
    expect(bodyOf(r, 'extension.step_fill_confirmed')).toMatchObject({ trustedPress: false });
    expect(await r.step.handle({ type: 'step.state', tabId: 7 }, panel)).toMatchObject({
      askSent: true,
    });
    // "Yes" opens the application's page at T-1021's "I sent it myself"; the extension records nothing.
    expect(await r.step.handle({ type: 'step.sentPage', tabId: 7 }, panel)).toEqual({ ok: true });
    expect(r.opened).toEqual([`${APP_ORIGIN}/applications/${APP_ID}#sent-myself`]);
    expect(r.ids()).not.toContain('applications.mark_sent');
    expect(r.calls.at(-1)).toMatchObject({ id: 'extension.step_fill_ended' });
    expect(await r.step.sessions.get(7)).toBeNull();
  });

  it('a press reported from another tab, a subframe or another site counts for nothing', async () => {
    const r = await filled();
    await r.step.handle({ type: 'step.pressed' }, fromPage(8));
    expect(await r.step.handle({ type: 'step.pressed' }, fromPage(7, FORM_URL, 3))).toEqual({
      error: 'rejected',
    });
    expect(
      await r.step.handle({ type: 'step.pressed' }, fromPage(7, 'https://example.com/')),
    ).toEqual({ error: 'rejected' });
    await r.load();
    expect(bodyOf(r, 'extension.step_fill_confirmed')).toMatchObject({ trustedPress: false });
  });

  it('a form step or a sign-in page is not a confirmation: watching goes on', async () => {
    for (const kind of ['form_step', 'account', 'unknown']) {
      const r = await filled(kind);
      await r.load();
      expect(r.ids()).not.toContain('extension.step_fill_confirmed');
      expect(r.ids()).not.toContain('extension.step_fill_ended');
    }
  });

  it('the watch script is injected only after the permission check, as a file', async () => {
    const r = await filled();
    await r.load();
    const at = r.events.findIndex((e) => e.startsWith('inject:watch/'));
    expect(r.events[at - 1]).toBe('contains:http://127.0.0.1/*');
    expect(r.events[at]).toBe('inject:watch/fixture.js:ISOLATED:0');
  });
});

describe('T-754 D16: how a session ends', () => {
  const endedWith = (r: Awaited<ReturnType<typeof filled>>) =>
    (bodyOf(r, 'extension.step_fill_ended') as { reason?: string } | undefined)?.reason;

  it('a visible check ends it', async () => {
    const r = await filled('check');
    await r.load();
    expect(endedWith(r)).toBe('check');
  });

  it('a page of another tenant ends it (the watch script says where it is)', async () => {
    const r = await filled('wrong_place');
    await r.load();
    expect(endedWith(r)).toBe('off_tenant');
  });

  it('a page off the system ends it before any injection', async () => {
    const r = await filled();
    r.tab.url = 'https://example.com/thanks';
    const before = r.injected.length;
    await r.load();
    expect(endedWith(r)).toBe('off_tenant');
    expect(r.injected.length).toBe(before);
  });

  it('an hour after the last fill ends it', async () => {
    const r = await filled();
    r.later(WATCH_FOR_MS + 1);
    await r.load();
    expect(endedWith(r)).toBe('timeout');
  });

  it('a permission taken away ends it, and is reported', async () => {
    const r = await filled();
    r.granted.clear();
    for (const cb of r.listeners.permRemoved) cb({ origins: ['http://127.0.0.1/*'] });
    await flush();
    await flush();
    expect(endedWith(r)).toBe('permission_removed');
    expect(bodyOf(r, 'extension.step_fill_permission')).toEqual({
      system: 'smartrecruiters',
      granted: false,
    });
  });

  it('a closed tab ends it, and Stop ends it', async () => {
    const r = await filled();
    for (const cb of r.listeners.removed) cb(7);
    await flush();
    expect(endedWith(r)).toBe('closed_tab');
    const s = await filled();
    expect(await s.step.handle({ type: 'step.stop', tabId: 7 }, panel)).toEqual({ stopped: true });
    expect(endedWith(s)).toBe('stopped');
  });
});
