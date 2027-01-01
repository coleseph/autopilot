/**
 * T-754 part 4: the panel's part for systems where the person sends, against a fake document. The
 * site's permission is asked inside the press with the origins the background named; only "Yes, I
 * sent it" reaches the server; page labels are written as text.
 */
import { describe, expect, it } from 'vitest';
import { pressViewOf, refusalText, stepStateOf, STEP_TEXT } from './step-view.js';
import { startStepPanel, type StepPanelRequest } from './step-panel.js';

interface FakeEl {
  hidden: boolean;
  disabled: boolean;
  textContent: string;
  children: string[];
  firstElementChild: { replaceChildren(t: string): void } | null;
  clicks: (() => void)[];
  addEventListener(type: string, cb: () => void): void;
  replaceChildren(...c: { textContent: string }[]): void;
}

function fakeEl(): FakeEl {
  const el: FakeEl = {
    hidden: false,
    disabled: false,
    textContent: '',
    children: [],
    firstElementChild: null,
    clicks: [],
    addEventListener(_t, cb) {
      el.clicks.push(cb);
    },
    replaceChildren(...c) {
      el.children = c.map((x) => x.textContent);
    },
  };
  return el;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(replies: Partial<Record<StepPanelRequest['type'], unknown>>) {
  const els = new Map<string, FakeEl>();
  const doc = {
    getElementById: (id: string) => {
      const e = els.get(id) ?? fakeEl();
      els.set(id, e);
      return e;
    },
    createElement: () => ({ textContent: '' }),
  } as unknown as Document;
  const sent: StepPanelRequest[] = [];
  const asked: (readonly string[])[] = [];
  const panel = startStepPanel({
    document: doc,
    send: (msg) => {
      sent.push(msg);
      return Promise.resolve(replies[msg.type]);
    },
    activeTabId: () => Promise.resolve(7),
    requestPermission: (origins) => {
      asked.push(origins);
      return Promise.resolve(true);
    },
  });
  const el = (id: string) => els.get(id) ?? fakeEl();
  const click = async (id: string) => {
    for (const cb of el(id).clicks) cb();
    await flush();
    await flush();
  };
  return { panel, el, click, sent, asked };
}

describe('T-754 part 4: the panel where the person sends', () => {
  it('asks the browser for exactly the origins the background named, in the click', async () => {
    const p = setup({
      'step.state': { kind: 'ask', system: 'taleo', origins: ['https://acme.taleo.net/*'] },
    });
    await flush();
    expect(p.el('step-allow').hidden).toBe(false);
    expect(p.el('step-text').textContent).toContain('Taleo');
    await p.click('step-allow');
    expect(p.asked).toEqual([['https://acme.taleo.net/*']]);
    expect(p.sent.map((m) => m.type)).toContain('step.permission');
  });

  it('shows the notice, then the counts and the person’s fields as text', async () => {
    const p = setup({
      'step.state': { kind: 'ready', system: 'workable', watching: false, askSent: false },
      'step.press': { ok: false, reason: 'notice' },
      'step.notice': {
        ok: true,
        status: 'filled',
        counts: { filled: 3, hadSomething: 1, yours: 1, never: 1 },
        yours: [{ label: '<b>Salary</b>', required: true, why: 'unknown' }],
      },
    });
    await flush();
    await p.click('step-fill');
    expect(p.el('step-notice').hidden).toBe(false);
    expect(p.el('step-text').textContent).toBe(STEP_TEXT.notice);
    await p.click('step-agree');
    expect(p.el('step-text').textContent).toContain('Filled 3.');
    expect(p.el('step-yours').children).toEqual(['<b>Salary</b> (required): yours to answer']);
  });

  it('asks "Did you send it?"; only yes goes to the background', async () => {
    const p = setup({
      'step.state': { kind: 'ready', system: 'workable', watching: true, askSent: true },
      'step.reportSent': { ok: true },
    });
    await flush();
    expect(p.el('step-asked').hidden).toBe(false);
    expect(p.el('step-stop').hidden).toBe(false);
    await p.click('step-not-yet');
    await p.click('step-unsure');
    expect(p.sent.map((m) => m.type)).not.toContain('step.reportSent');
    await p.click('step-yes');
    expect(p.sent.map((m) => m.type)).toContain('step.reportSent');
    expect(p.el('step-text').textContent).toBe(STEP_TEXT.reported);
    await p.click('step-stop');
    expect(p.el('step-text').textContent).toBe(STEP_TEXT.stopped);
  });

  it('shows nothing on other pages, and fixed words for a system not filled yet', async () => {
    const none = setup({ 'step.state': { kind: 'none' } });
    await flush();
    expect(none.el('step').hidden).toBe(true);
    const later = setup({ 'step.state': { kind: 'not_yet', system: 'icims' } });
    await flush();
    expect(later.el('step-text').textContent).toBe(STEP_TEXT.notYet('icims'));
  });
});

describe('T-754 part 4: the panel view', () => {
  it('a reply that does not parse shows fixed words', () => {
    expect(stepStateOf({ kind: 'ask', origins: [] })).toEqual({ kind: 'none' });
    expect(pressViewOf({ ok: true })).toEqual({
      notice: false,
      status: STEP_TEXT.failed,
      yours: [],
    });
    expect(pressViewOf({ ok: false, reason: 'check_seen' }).status).toBe(refusalText('check_seen'));
    expect(refusalText('made up')).toBe(STEP_TEXT.failed);
  });

  it('a page that moved on says so', () => {
    const v = pressViewOf({
      ok: true,
      status: 'page_moved',
      counts: { filled: 1, hadSomething: 0, yours: 0, never: 0 },
      yours: [{ label: '', required: false, why: 'never' }],
    });
    expect(v.status).toContain('moved on');
    expect(v.yours).toEqual(['A field: never filled by Autopilot']);
  });
});
