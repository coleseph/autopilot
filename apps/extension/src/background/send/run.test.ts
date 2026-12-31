/** T-957 part 2: the worker's side of a send, with a fake API, tab and clock. */
import { ApiError, type RouteContract } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import type { AuthedApi } from '../api.js';
import { fakeArea } from '../test-helpers.js';
import { SEND_KEY } from './journal.js';
import type { ContentInput } from './own-tab.js';
import { createSendController } from './run.js';

const URL_HERE = 'http://127.0.0.1:4010/greenhouse/fixtureco/jobs/1';
const TOKEN = 't'.repeat(120);
const FILE = '0190a0b0-0000-7000-8000-00000000f957';
const TAB = 41;
const base = { signature: 's1', label: 'x', sensitivity: 'S1', source: 'account', factIds: [] };
const file = { fileId: FILE, name: 'r.pdf', mimeType: 'application/pdf', size: 3 };
const attempt = (over: object = {}) => ({
  attemptId: '0190a0b0-0000-7000-8000-00000000b957',
  applicationId: '0190a0b0-0000-7000-8000-00000000a957',
  ats: 'greenhouse',
  applyUrl: URL_HERE,
  targetHost: '127.0.0.1:4010',
  traceId: 'trace',
  plan: {
    version: 1,
    ats: 'greenhouse',
    ops: [{ ...base, kind: 'attach', file }],
    needsYou: [],
    skipped: [],
    complete: true,
  },
  files: [{ ref: 's1', name: 'r.pdf', mimeType: 'application/pdf', contentBase64: 'QUJD' }],
  token: TOKEN,
  ...over,
});
const facts = { url: URL_HERE, checkClass: 'none', signedIn: false, issueKinds: [] };
const permit = { permit: 'p'.repeat(43), expiresAt: '2027-01-01T00:00:00.000Z', env: 'test' };
const whole = { filled: 1, needsYou: 0, skipped: 0, issues: 0, challenge: false };
const failure = (status: number) =>
  new ApiError(status, { error: { code: 'internal', message: 'x', traceId: 't' } });

/** The answers in play; a test changes the one it is about. A function answers when it is called. */
function rig() {
  const session = fakeArea();
  const answers: Record<string, unknown> = {
    'extension_send.next': { attempt: attempt() },
    'extension_send.permit': permit,
    'extension_send.redeem': { go: true },
    'extension_send.result': { ok: true },
    'send.page': facts,
    'send.click': { clicked: true, state: 'confirmed' },
    'send.state': { state: 'confirmed' },
    'fill.start': { ok: true },
  };
  const log: string[] = [];
  const bodies: Record<string, unknown> = {};
  const closed: number[] = [];
  const env = { paired: true, window: true, loads: true, summary: whole as object | null };
  const answer = async (key: string, sent: unknown): Promise<unknown> => {
    log.push(key);
    bodies[key] = sent;
    const a = answers[key];
    const value: unknown = typeof a === 'function' ? await (a as () => unknown)() : a;
    if (value instanceof Error) throw value;
    return value;
  };
  const say = (msg: object, over: object = {}) =>
    send.onContent({
      ok: true,
      from: 'content',
      msg,
      tabId: TAB,
      frameId: 0,
      documentId: 'd',
      url: URL_HERE,
      ats: 'greenhouse',
      ...over,
    } as ContentInput);
  const ready = () => say({ type: 'page.ready', ats: 'greenhouse' });
  const send = createSendController({
    api: {
      call: (contract: RouteContract, ...args: unknown[]) =>
        answer(contract.id, (args[0] as { body?: unknown } | undefined)?.body),
    } as unknown as AuthedApi,
    isPaired: () => Promise.resolve(env.paired),
    session,
    target: 'test',
    hasWindow: () => Promise.resolve(env.window),
    openTab: (url) => {
      log.push(`open ${url}`);
      // The page reports in while the tab is still opening.
      if (env.loads) queueMicrotask(() => void ready());
      return Promise.resolve(TAB);
    },
    closeTab: (id) => {
      closed.push(id);
      return Promise.resolve();
    },
    sendToTab: async (_tabId, msg) => {
      const { type } = msg as { type: string };
      if (type === 'fill.start' && env.summary !== null)
        await say({ type: 'fill.result', summary: env.summary });
      return answer(type, msg);
    },
    stayAwake: () => {
      log.push('awake');
      return () => log.push('asleep');
    },
    // Real time never passes; a wait ends after everything else had its turn.
    wait: async () => {
      for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
    },
  });
  const journal = () => session.data.get(SEND_KEY) as { stage: string } | undefined;
  const steps = () => log.filter((l) => l.includes('_send.')).map((l) => l.split('.')[1]);
  return { answers, bodies, closed, env, journal, log, ready, say, send, session, steps };
}
const outcomeOf = (r: ReturnType<typeof rig>) =>
  (r.bodies['extension_send.result'] as { outcome?: string } | undefined)?.outcome;

describe('one attempt (T-957)', () => {
  it('opens, fills, asks twice, presses, reports and closes', async () => {
    const r = rig();
    await r.send.tick();
    expect(r.log).toEqual([
      'awake',
      'extension_send.next',
      `open ${URL_HERE}`,
      'fill.start',
      'send.page',
      'extension_send.permit',
      'send.page',
      'extension_send.redeem',
      'send.click',
      'extension_send.result',
      'asleep',
    ]);
    expect(outcomeOf(r)).toBe('submitted');
    expect(r.closed).toEqual([TAB]);
    expect(r.journal()).toBeUndefined();
  });

  it('writes its stage before each step that counts, and never the permit or the plan', async () => {
    const r = rig();
    const seen: Record<string, unknown> = {};
    for (const key of [
      'fill.start',
      'extension_send.redeem',
      'send.click',
      'extension_send.result',
    ]) {
      const value = r.answers[key];
      r.answers[key] = () => {
        seen[key] = r.journal()?.stage;
        expect(JSON.stringify([...r.session.data])).not.toMatch(/pppp|QUJD|r\.pdf/);
        return value;
      };
    }
    await r.send.tick();
    expect(seen).toEqual({
      'fill.start': 'filling',
      'extension_send.redeem': 'redeeming',
      'send.click': 'pressing',
      'extension_send.result': 'reporting',
    });
  });

  it('asks nothing while unpaired or without a window, and one turn at a time', async () => {
    const r = rig();
    r.env.paired = false;
    await r.send.tick();
    r.env.paired = true;
    r.env.window = false;
    await r.send.tick();
    expect(r.steps()).toEqual([]);
    r.env.window = true;
    await Promise.all([r.send.tick(), r.send.tick()]);
    expect(r.steps()).toEqual(['next', 'permit', 'redeem', 'result']);
  });

  it('opens nothing when nothing waits or the server cannot be reached', async () => {
    const r = rig();
    r.answers['extension_send.next'] = { idle: 'nothing_waiting' };
    await r.send.tick();
    r.answers['extension_send.next'] = failure(503);
    await r.send.tick();
    expect(r.steps()).toEqual(['next', 'next']);
    expect(r.journal()).toBeUndefined();
  });

  it.each<[string, object]>([
    ['a real host outside production', { applyUrl: 'https://boards.greenhouse.io.example/x' }],
    ['a host the server did not name', { targetHost: '127.0.0.1:1' }],
    ['another hiring system', { ats: 'lever' }],
    ['a plan that is not complete', { plan: { ...attempt().plan, complete: false } }],
    ['a plan it cannot read', { plan: {} }],
  ])('gives back an attempt for %s and opens no tab', async (_name, over) => {
    const r = rig();
    r.answers['extension_send.next'] = { attempt: attempt(over) };
    await r.send.tick();
    expect(r.steps()).toEqual(['next', 'result']);
    expect(outcomeOf(r)).toBe('not_clicked');
    expect(r.closed).toEqual([]);
  });
});

describe('the server decides (T-957)', () => {
  it.each(['extension_send.permit', 'extension_send.redeem'])(
    'a refusal at %s ends it: no press, no report, the tab closed',
    async (key) => {
      const r = rig();
      r.answers[key] = { refused: 'route_closed' };
      await r.send.tick();
      expect(r.log).not.toContain('send.click');
      expect(r.steps()).not.toContain('result');
      expect(r.closed).toEqual([TAB]);
      expect(r.journal()).toBeUndefined();
    },
  );

  it.each<[string, object | null]>([
    ['an answer that did not go in', { ...whole, issues: 1, needsYou: 1 }],
    ['a check that stopped the fill', { ...whole, challenge: true }],
    ['no word from the page', null],
  ])('tells the server about a fill with %s', async (_name, summary) => {
    const r = rig();
    r.env.summary = summary;
    r.answers['extension_send.permit'] = { refused: 'page_not_ready' };
    await r.send.tick();
    expect(r.bodies['extension_send.permit']).toMatchObject({
      page: { issueKinds: ['invalid_field'] },
    });
  });

  it.each<[string, unknown]>([
    ['no answer', new TypeError('network')],
    ['a refused permit', failure(403)],
    ['a server error', failure(500)],
  ])('T-957 AC 1: presses nothing without a go: %s', async (_name, answer) => {
    const r = rig();
    r.answers['extension_send.redeem'] = answer;
    await r.send.tick();
    expect(r.log).not.toContain('send.click');
    expect(outcomeOf(r)).toBe('not_clicked');
  });

  it('T-957 AC 2: does not redeem a permit from another environment', async () => {
    const r = rig();
    r.answers['extension_send.permit'] = { ...permit, env: 'prod' };
    await r.send.tick();
    expect(r.steps()).toEqual(['next', 'permit', 'result']);
  });

  it('gives back an attempt whose page never loads or whose tab was closed', async () => {
    const slow = rig();
    slow.env.loads = false;
    await slow.send.tick();
    expect(outcomeOf(slow)).toBe('not_clicked');
    const shut = rig();
    shut.answers['send.page'] = new Error('no tab');
    await shut.send.tick();
    expect(outcomeOf(shut)).toBe('not_clicked');
  });
});

describe('after the press (T-957 D6)', () => {
  it.each([
    ['confirmed', 'submitted'],
    ['check', 'challenge'],
    ['errors', 'site_rejected'],
    ['none', 'unclear'],
  ])('a page that shows %s is %s', async (state, outcome) => {
    const r = rig();
    r.answers['send.click'] = { clicked: true, state };
    await r.send.tick();
    expect(outcomeOf(r)).toBe(outcome);
  });

  it('reads the next page when the press took the tab away', async () => {
    const r = rig();
    r.answers['send.click'] = async () => {
      await r.ready();
      return new Error('the message channel closed');
    };
    await r.send.tick();
    expect(outcomeOf(r)).toBe('submitted');
  });

  it.each<[string, unknown]>([
    ['no page follows', new Error('closed')],
    ['the page says something it should not', { clicked: true, state: 'sent' }],
  ])('T-957 AC 5: is unclear when %s', async (_name, answer) => {
    const r = rig();
    r.answers['send.click'] = answer;
    await r.send.tick();
    expect(outcomeOf(r)).toBe('unclear');
  });

  it('a page that changed at the last moment was not pressed', async () => {
    const r = rig();
    r.answers['send.click'] = { clicked: false };
    await r.send.tick();
    expect(outcomeOf(r)).toBe('not_clicked');
  });

  it('T-957 AC 1: keeps a report the server did not take, and sends it again without a press', async () => {
    const r = rig();
    r.answers['extension_send.result'] = failure(503);
    await r.send.tick();
    expect(r.journal()).toMatchObject({ stage: 'reporting', outcome: 'submitted' });
    r.log.length = 0;
    r.answers['extension_send.result'] = failure(409);
    await r.send.tick();
    expect(r.steps()).toEqual(['result']);
    expect(outcomeOf(r)).toBe('submitted');
    expect(r.journal()).toBeUndefined();
  });
});

describe('a worker that was stopped (T-957 D7)', () => {
  const left = async (entry: object) => {
    const r = rig();
    await r.session.set({ [SEND_KEY]: { token: TOKEN, tabId: TAB, ...entry } });
    return r;
  };

  it.each(['filling', 'redeeming'])(
    'before the press (%s) gives the attempt back',
    async (stage) => {
      const r = await left({ stage });
      await r.send.tick();
      expect(r.log).toEqual(['awake', 'extension_send.result', 'asleep']);
      expect(outcomeOf(r)).toBe('not_clicked');
      expect(r.closed).toEqual([TAB]);
    },
  );

  it('T-957 AC 1: after the press only looks at the tab', async () => {
    const r = await left({ stage: 'pressing' });
    await r.send.tick();
    expect(r.log).toEqual(['awake', 'send.state', 'extension_send.result', 'asleep']);
    expect(outcomeOf(r)).toBe('submitted');
    const gone = await left({ stage: 'pressing' });
    gone.answers['send.state'] = new Error('no tab');
    await gone.send.tick();
    expect(outcomeOf(gone)).toBe('unclear');
  });

  it('starts afresh over an entry it cannot read', async () => {
    const r = await left({ stage: 'what' });
    await r.send.tick();
    expect(outcomeOf(r)).toBe('submitted');
  });
});

describe('the tab of its own (T-957 D10)', () => {
  it('answers its own tab from memory and leaves every other tab to the person’s fill', async () => {
    const r = rig();
    const got: Record<string, unknown> = {};
    r.answers['fill.start'] = async () => {
      got['busy'] = r.send.busy();
      got['ready'] = await r.ready();
      got['plan'] = await r.say({ type: 'plan.request' });
      got['file'] = await r.say({ type: 'file.request', fileId: FILE });
      got['other file'] = await r.say({ type: 'file.request', fileId: attempt().applicationId });
      got['submit'] = await r.say({ type: 'submit.observed' });
      got['other tab'] = await r.say({ type: 'plan.request' }, { tabId: 7 });
      got['frame'] = await r.say({ type: 'plan.request' }, { frameId: 3 });
      const away = { url: 'http://localhost:4010/greenhouse/x' };
      got['other host'] = await r.say({ type: 'plan.request' }, away);
      got['file, other host'] = await r.say({ type: 'file.request', fileId: FILE }, away);
      return { ok: true };
    };
    await r.send.tick();
    expect(r.send.busy()).toBe(false);
    expect(got).toMatchObject({
      busy: true,
      ready: { reply: { fill: false } },
      plan: { reply: { type: 'plan', plan: { ats: 'greenhouse' } } },
      file: { reply: { type: 'file', base64: 'QUJD' } },
      'other file': { reply: { error: 'not_allowed' } },
      submit: { reply: { ok: true } },
      'other tab': null,
      frame: { reply: { error: 'embed_refused' } },
      'other host': { reply: { error: 'not_ready' } },
      'file, other host': { reply: { error: 'not_allowed' } },
    });
    expect(await r.say({ type: 'plan.request' })).toBeNull();
  });
});
