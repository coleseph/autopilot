/**
 * T-754 part 4, Security's reading (2027-01-01): a Stop, a closed tab or a permission taken away
 * while the server answers ends the press; a check is never forgotten; a step with nothing of ours
 * still asks the server; a session of another job ends; the fragment of the address never leaves.
 */
import { describe, expect, it } from 'vitest';
import { EXT_ID } from '../test-helpers.js';
import { createStepFill } from './controller.js';
import {
  FILL_OK,
  FORM_URL,
  PANEL,
  PLAN_OK,
  fakeApi,
  fakeStepChrome,
  flush,
  playing,
} from './test-helpers.js';

const panel = { id: EXT_ID, url: PANEL };

type Over = Parameters<typeof fakeApi>[0];

function rig(script = playing(), over: Over = {}) {
  const c = fakeStepChrome(script);
  const a = fakeApi(over);
  const step = createStepFill({ chrome: c.chrome, api: a.api, target: 'test', now: () => 1000 });
  const send = (msg: object) => step.handle(msg, panel);
  return { ...c, ...a, step, send };
}

/** A rig whose server answer to `id` waits until the test has done `during`. */
function paused(id: string, during: (r: ReturnType<typeof rig>) => unknown) {
  const held: { r?: ReturnType<typeof rig> } = {};
  const base = fakeApi();
  const r = rig(playing(), {
    [id]: (args) => {
      const real = (base.api.call as (c: { id: string }, a: unknown) => Promise<unknown>)(
        { id },
        args,
      );
      return (async () => {
        if (held.r !== undefined) await during(held.r);
        return real;
      })();
    },
  });
  held.r = r;
  return r;
}

const stop = (r: ReturnType<typeof rig>) =>
  r.send({ type: 'step.stop', tabId: 7 }).then(() => undefined);
const closeTab = (r: ReturnType<typeof rig>) => {
  for (const cb of r.listeners.removed) cb(7);
  return flush();
};
const removePermission = (r: ReturnType<typeof rig>) => {
  r.granted.clear();
  for (const cb of r.listeners.permRemoved) cb({ origins: ['http://127.0.0.1/*'] });
  return flush().then(flush).then(flush);
};

const ends = [
  ['Stop', stop],
  ['a closed tab', closeTab],
  ['the permission taken away', removePermission],
] as const;

describe('point 1: an end while the server answers ends the press', () => {
  for (const [name, end] of ends) {
    it(`${name} during values: the page is not filled`, async () => {
      const r = paused('extension.step_fill_values', end);
      const out = await r.send({ type: 'step.press', tabId: 7 });
      expect(out).toMatchObject({ ok: false });
      expect(r.events).not.toContain('message:step.fill');
      expect(r.ids()).not.toContain('extension.step_fill_result');
      expect(await r.step.sessions.get(7)).toBeNull();
    });

    it(`${name} during result: nothing is stored and no watch follows`, async () => {
      const r = paused('extension.step_fill_result', end);
      expect(await r.send({ type: 'step.press', tabId: 7 })).toEqual({
        ok: false,
        reason: 'session_ended',
      });
      expect(await r.step.sessions.get(7)).toBeNull();
      for (const cb of r.listeners.updated) cb(7, { status: 'complete' });
      await flush();
      expect(r.injected.filter((f) => f.startsWith('watch/'))).toEqual([]);
    });
  }

  it('a permission lost while values is answered is read again before the fill', async () => {
    const r = paused('extension.step_fill_values', (x) => {
      x.granted.clear();
    });
    expect(await r.send({ type: 'step.press', tabId: 7 })).toEqual({
      ok: false,
      reason: 'no_permission',
    });
    expect(r.events).not.toContain('message:step.fill');
  });
});

describe('point 2: a check is kept until the server has it', () => {
  it('a check in the fill is ended before result, and result is not needed for it', async () => {
    const r = rig(playing(PLAN_OK, { ...FILL_OK, status: 'check' }), {
      'extension.step_fill_result': () => {
        throw new Error('down');
      },
    });
    expect(await r.send({ type: 'step.press', tabId: 7 })).toMatchObject({ reason: 'check' });
    expect(r.ids()).toContain('extension.step_fill_ended');
    expect(r.ids()).not.toContain('extension.step_fill_result');
    expect(await r.step.sessions.checks()).toEqual([]);
  });

  it('a failed ended is sent again before the next open, and nothing is filled until it went', async () => {
    let down = true;
    const r = rig(playing(PLAN_OK, { ...FILL_OK, status: 'check' }), {
      'extension.step_fill_ended': () => {
        if (down) throw new Error('down');
        return { ended: true };
      },
    });
    await r.send({ type: 'step.press', tabId: 7 });
    expect(await r.step.sessions.checks()).toHaveLength(1);

    // Still down: the next press opens, sees the pending check for this application and fills nothing.
    const before = r.events.filter((e) => e === 'message:step.fill').length;
    expect(await r.send({ type: 'step.press', tabId: 7 })).toEqual({
      ok: false,
      reason: 'check_seen',
    });
    expect(r.events.filter((e) => e === 'message:step.fill').length).toBe(before);

    down = false;
    await r.send({ type: 'step.press', tabId: 7 });
    expect(await r.step.sessions.checks()).toEqual([]);
    const opens = r.calls.map((c) => c.id).lastIndexOf('extension.step_fill_open');
    expect(r.calls.map((c) => c.id).slice(0, opens)).toContain('extension.step_fill_ended');
  });
});

describe('points 3 to 5', () => {
  it('a step with no field of ours still calls values, with empty lists', async () => {
    const r = rig(playing({ ...PLAN_OK, answerKeys: [], questionKeys: [] }));
    expect(await r.send({ type: 'step.press', tabId: 7 })).toMatchObject({ ok: true });
    const v = r.calls.find((c) => c.id === 'extension.step_fill_values');
    expect(v?.args).toMatchObject({ body: { answerKeys: [], questionKeys: [] } });
    expect(r.ids()).toContain('extension.step_fill_result');
  });

  it('switch_off from values ends the session', async () => {
    const r = rig(playing(), {
      'extension.step_fill_values': () => ({ allowed: false, reason: 'switch_off' }),
    });
    expect(await r.send({ type: 'step.press', tabId: 7 })).toEqual({
      ok: false,
      reason: 'switch_off',
    });
    expect(r.ids()).toContain('extension.step_fill_ended');
    expect(await r.step.sessions.get(7)).toBeNull();
  });

  it('the part after # never leaves', async () => {
    const r = rig();
    r.tab.url = `${FORM_URL}#token=site-secret`;
    await r.send({ type: 'step.press', tabId: 7 });
    expect(JSON.stringify(r.calls)).not.toContain('site-secret');
    expect(r.calls.find((c) => c.id === 'extension.step_fill_open')?.args).toEqual({
      body: { url: FORM_URL },
    });
  });
});
