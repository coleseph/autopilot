/** T-745 part 2: the guard sees an edit box that no longer matches the text it loaded with. */
import { describe, expect, it } from 'vitest';
import {
  attachUnsavedGuard,
  hasUnsavedEdit,
  submitVerdict,
  type GuardDoc,
  type GuardWin,
} from './unsaved-edit-guard.js';

const root = (boxes: { value: string; defaultValue: string }[]) =>
  ({ querySelectorAll: () => boxes }) as unknown as ParentNode;

describe('unsaved edit guard (T-745 part 2)', () => {
  it('is clean when every box still holds the text it loaded with', () => {
    expect(hasUnsavedEdit(root([{ value: 'a', defaultValue: 'a' }]))).toBe(false);
    expect(hasUnsavedEdit(root([]))).toBe(false);
  });

  it('warns when any box was changed', () => {
    expect(
      hasUnsavedEdit(
        root([
          { value: 'a', defaultValue: 'a' },
          { value: 'b!', defaultValue: 'b' },
        ]),
      ),
    ).toBe(true);
  });

  it('lets the form that holds the changed box save, and refuses any other form', () => {
    const changed = root([{ value: 'b!', defaultValue: 'b' }]);
    const other = root([]);
    expect(submitVerdict(changed, changed)).toBe('save');
    expect(submitVerdict(other, changed)).toBe('block');
    expect(submitVerdict(other, root([]))).toBe('allow');
  });
});

type Handler = (e: Event) => void;

/** A document and window that record their listeners, over boxes the test can change. */
function rig(boxes: { value: string; defaultValue: string }[], confirms = false) {
  const on = new Map<string, Handler>();
  const log: string[] = [];
  const doc = {
    querySelectorAll: () => boxes,
    addEventListener: (t: string, f: Handler) => on.set(`doc:${t}`, f),
    removeEventListener: (t: string) => on.delete(`doc:${t}`),
  } as unknown as GuardDoc;
  const win: GuardWin = {
    addEventListener: (t, f) => on.set(`win:${t}`, f),
    removeEventListener: (t) => on.delete(`win:${t}`),
    alert: (t) => log.push(`alert:${t}`),
    confirm: (t) => {
      log.push(`confirm:${t}`);
      return confirms;
    },
  };
  const detach = attachUnsavedGuard(doc, win, { warning: 'leave?', block: 'save first' });
  const fire = (key: string, e: object) => {
    const ev = { defaultPrevented: false, preventDefault: () => log.push('prevented'), ...e };
    on.get(key)?.(ev as never);
  };
  return { on, log, fire, detach };
}

const link = { closest: () => ({}) };
const NOT_LINK = { closest: () => null };

describe('the guard on a page (T-745 part 2)', () => {
  it('asks before a link is followed with an unsaved edit, and stops it on no', () => {
    const r = rig([{ value: 'b!', defaultValue: 'b' }]);
    r.fire('doc:click', { target: link, stopPropagation: () => r.log.push('stopped') });
    expect(r.log).toEqual([expect.stringMatching(/^confirm:/), 'prevented', 'stopped']);
  });

  it('lets a link through on yes, and with nothing unsaved asks nothing', () => {
    const yes = rig([{ value: 'b!', defaultValue: 'b' }], true);
    yes.fire('doc:click', { target: link });
    expect(yes.log).toEqual([expect.stringMatching(/^confirm:/)]);
    const clean = rig([{ value: 'b', defaultValue: 'b' }]);
    clean.fire('doc:click', { target: link });
    clean.fire('doc:click', { target: NOT_LINK });
    expect(clean.log).toEqual([]);
  });

  it('refuses another form while an edit is unsaved and lets the edit form save', () => {
    const boxes = [{ value: 'b!', defaultValue: 'b' }];
    const r = rig(boxes);
    r.fire('doc:submit', { target: { querySelectorAll: () => [] } });
    expect(r.log).toEqual(['prevented', expect.stringMatching(/^alert:/)]);
    r.log.length = 0;
    r.fire('doc:submit', { target: { querySelectorAll: () => boxes } });
    r.fire('win:beforeunload', {});
    r.fire('doc:click', { target: link });
    expect(r.log).toEqual([]);
  });

  it('prompts on reload with an unsaved edit and removes its listeners on detach', () => {
    const r = rig([{ value: 'b!', defaultValue: 'b' }]);
    r.fire('win:beforeunload', {});
    expect(r.log).toEqual(['prevented']);
    r.detach();
    expect(r.on.size).toBe(0);
  });
});
