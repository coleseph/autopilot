/**
 * The side panel's Sending section (T-955 part 3b), against a fake document: it shows whether
 * automatic sending is on, offers Stop only while it is, and Stop sends only `panel.stopSending`.
 */
import { describe, expect, it, vi } from 'vitest';
import { startPanel, type PanelEnv } from './panel.js';

interface FakeEl {
  id: string;
  hidden: boolean;
  disabled: boolean;
  checked: boolean;
  textContent: string;
  type: string;
  clicks: (() => void)[];
  addEventListener(type: string, cb: () => void): void;
  replaceChildren(): void;
  append(): void;
  after(): void;
}
const fakeEl = (id = ''): FakeEl => ({
  id,
  hidden: false,
  disabled: false,
  checked: false,
  textContent: '',
  type: '',
  clicks: [],
  addEventListener(_type, cb) {
    this.clicks.push(cb);
  },
  replaceChildren() {},
  append() {},
  after() {},
});

function setup(replies: Record<string, unknown>) {
  const els = new Map<string, FakeEl>();
  const doc = {
    getElementById: (id: string) => {
      if (!els.has(id)) els.set(id, fakeEl(id));
      return els.get(id) ?? null;
    },
    createElement: () => fakeEl(),
  } as unknown as Document;
  const sent: string[] = [];
  const env: PanelEnv = {
    document: doc,
    send: (msg) => {
      sent.push(msg.type);
      const r = replies[msg.type];
      return Promise.resolve(typeof r === 'function' ? (r as () => unknown)() : r);
    },
    activeTabId: () => Promise.resolve(null),
    onBackground: () => undefined,
  };
  const get = (id: string): FakeEl => {
    const e = els.get(id);
    if (e === undefined) throw new Error(id);
    return e;
  };
  return { env, sent, get };
}
const PAIRED = { paired: true, prefs: { autoFillOnOpen: false } };

describe('side panel sending section (T-955 part 3b)', () => {
  it('shows that sending is on and offers Stop', async () => {
    const s = setup({ 'panel.state': PAIRED, 'panel.sending': { sending: 'on' } });
    await startPanel(s.env).refresh();
    expect(s.get('sending').hidden).toBe(false);
    expect(s.get('sending-status').textContent).toBe('Automatic sending is on.');
    expect(s.get('stop-sending').hidden).toBe(false);
  });

  it('shows paused or off with no Stop, and hides the section when not paired', async () => {
    const s = setup({ 'panel.state': PAIRED, 'panel.sending': { sending: 'paused' } });
    await startPanel(s.env).refresh();
    expect(s.get('stop-sending').hidden).toBe(true);
    expect(s.get('sending-status').textContent).toContain('paused');
    const off = setup({
      'panel.state': { paired: false, prefs: { autoFillOnOpen: false } },
      'panel.sending': { sending: 'on' },
    });
    await startPanel(off.env).refresh();
    expect(off.get('sending').hidden).toBe(true);
    expect(off.sent).not.toContain('panel.sending');
  });

  it('Stop sends only panel.stopSending, then reads the status again and says it stopped', async () => {
    let on = true;
    const s = setup({
      'panel.state': PAIRED,
      'panel.sending': () => ({ sending: on ? 'on' : 'off' }),
      'panel.stopSending': () => {
        on = false;
        return { stopped: true, alreadySending: 0 };
      },
    });
    await startPanel(s.env).refresh();
    s.get('stop-sending').clicks[0]?.();
    await vi.waitFor(() => {
      expect(s.get('stop-sending').hidden).toBe(true);
    });
    expect(s.sent.filter((t) => t === 'panel.stopSending')).toHaveLength(1);
    expect(s.get('stop-sending').hidden).toBe(true);
    expect(s.get('status').textContent).toContain('back in your review list');
  });
});
