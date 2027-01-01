/**
 * The step driver over a small stand-in page (T-754 AC 4). The same driver runs in a real browser
 * in packages/ats-adapters/src/step/step-fill.e2e.test.ts; here every branch is walked without one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStepDriver } from './driver.js';
import { watchPage } from './watch.js';
import type { StepSpec } from './fill-step.js';

class FakeEl {
  tagName = 'INPUT';
  parentElement: FakeEl | null = null;
  textContent: string | null = '';
  events: string[] = [];
  attrs: Record<string, string> = {};
  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }
  closest(): FakeEl | null {
    return this.parentElement;
  }
  dispatchEvent(e: { type: string }): boolean {
    this.events.push(e.type);
    return true;
  }
}
class FakeInput extends FakeEl {
  held = '';
  checked = false;
  files: { length: number } | null = null;
  presses = 0;
  get value(): string {
    return this.held;
  }
  set value(v: string) {
    this.held = v;
  }
  click(): void {
    this.presses += 1;
    this.checked = true;
  }
}
class FakeTextArea extends FakeEl {
  held = '';
  override tagName = 'TEXTAREA';
  get value(): string {
    return this.held;
  }
  set value(v: string) {
    this.held = v;
  }
}
class FakeOption {
  selected = false;
  constructor(
    readonly text: string,
    readonly value: string,
    readonly disabled = false,
  ) {}
}
class FakeSelect extends FakeEl {
  override tagName = 'SELECT';
  options: FakeOption[] = [];
  get selectedIndex(): number {
    return this.options.findIndex((o) => o.selected);
  }
}
class FakeTransfer {
  files = { length: 0 };
  items = {
    add: (): void => {
      this.files = { length: this.files.length + 1 };
    },
  };
}

function page(els: Record<string, FakeEl | FakeEl[]>): Document {
  return {
    defaultView: {
      HTMLInputElement: FakeInput,
      HTMLTextAreaElement: FakeTextArea,
      HTMLSelectElement: FakeSelect,
    },
    querySelector(selector: string): FakeEl | null {
      return selector.includes('password')
        ? ((els['account'] as FakeEl | undefined) ?? null)
        : null;
    },
    querySelectorAll(selector: string): FakeEl[] {
      if (selector === '!!') throw new Error('bad selector');
      const found = els[selector];
      return found === undefined ? [] : Array.isArray(found) ? found : [found];
    },
  } as unknown as Document;
}

function group(...members: FakeInput[]): FakeEl {
  const field = new FakeEl();
  field.tagName = 'FIELDSET';
  for (const m of members) {
    m.attrs['type'] = 'radio';
    m.parentElement = field;
  }
  return field;
}

beforeEach(() => {
  vi.stubGlobal('HTMLInputElement', FakeInput);
  vi.stubGlobal('HTMLTextAreaElement', FakeTextArea);
  vi.stubGlobal('DataTransfer', FakeTransfer);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const FILE = { name: 'resume.pdf', mimeType: 'application/pdf', bytes: new Uint8Array([1]) };

describe('the step driver writes only into what is empty (T-754 AC 4)', () => {
  it('types into an empty text field and announces input and change, nothing else', () => {
    const a = new FakeInput();
    const b = new FakeTextArea();
    const driver = createStepDriver(page({ '#a': a, '#b': b }));
    expect(driver.typeIfEmpty('#a', 'Ada')).toBe('filled');
    expect(driver.typeIfEmpty('#b', 'Hello')).toBe('filled');
    expect([a.held, b.held]).toEqual(['Ada', 'Hello']);
    expect(a.events).toEqual(['input', 'change']);
    expect(b.events).toEqual(['input', 'change']);
  });

  it('leaves a text field that holds anything exactly as it was', () => {
    const a = new FakeInput();
    a.held = ' ';
    const driver = createStepDriver(page({ '#a': a }));
    expect(driver.typeIfEmpty('#a', 'Ada')).toBe('had_something');
    expect(a.held).toBe(' ');
    expect(a.events).toEqual([]);
  });

  it('does nothing when the selector is missing, ambiguous, invalid or of another kind', () => {
    const driver = createStepDriver(
      page({ '#two': [new FakeInput(), new FakeInput()], '#sel': new FakeSelect() }),
    );
    expect(driver.typeIfEmpty('#none', 'x')).toBe('missing');
    expect(driver.typeIfEmpty('#two', 'x')).toBe('missing');
    expect(driver.typeIfEmpty('!!', 'x')).toBe('missing');
    expect(driver.typeIfEmpty('#sel', 'x')).toBe('missing');
    expect(driver.selectIfEmpty('#none', 'x')).toBe('missing');
    expect(driver.attachIfEmpty('#none', FILE)).toBe('missing');
    expect(driver.choiceRefusal(['#none'], ['#none'], [])).toBe('missing');
    expect(driver.pressOne(['#none'], '#none', [], [])).toBe('missing');
  });

  it('chooses the one option with the exact label in an empty select', () => {
    const s = new FakeSelect();
    const blank = new FakeOption('Choose', '');
    blank.selected = true;
    s.options = [blank, new FakeOption(' United  States ', 'us')];
    const driver = createStepDriver(page({ '#s': s }));
    expect(driver.selectIfEmpty('#s', 'Canada')).toBe('option_missing');
    expect(driver.selectIfEmpty('#s', 'united states')).toBe('filled');
    expect(s.options[1]?.selected).toBe(true);
    expect(s.events).toEqual(['input', 'change']);
  });

  it('leaves a select that holds a choice, and refuses two options with the same label', () => {
    const held = new FakeSelect();
    const canada = new FakeOption('Canada', 'ca');
    canada.selected = true;
    held.options = [canada, new FakeOption('United States', 'us')];
    const twice = new FakeSelect();
    twice.options = [new FakeOption('Yes', 'a'), new FakeOption('Yes', 'b')];
    const driver = createStepDriver(page({ '#held': held, '#twice': twice }));
    expect(driver.selectIfEmpty('#held', 'United States')).toBe('had_something');
    expect(held.options[1]?.selected).toBe(false);
    expect(driver.selectIfEmpty('#twice', 'Yes')).toBe('option_missing');
    expect(twice.events).toEqual([]);
  });

  it('checks every choice before any is pressed, and presses nothing while checking', () => {
    const yes = new FakeInput();
    const no = new FakeInput();
    group(yes, no);
    const text = new FakeInput();
    text.attrs['type'] = 'text';
    text.parentElement = new FakeEl();
    const driver = createStepDriver(page({ '#yes': yes, '#no': no, '#t': text }));
    expect(driver.choiceRefusal(['#yes', '#no'], [], [])).toBe('missing');
    expect(driver.choiceRefusal(['#yes', '#no'], ['#yes'], [])).toBeNull();
    expect(driver.choiceRefusal(['#yes', '#no', '#t'], ['#yes', '#t'], [])).toBe('not_a_choice');
    expect([yes.presses, no.presses, text.presses]).toEqual([0, 0, 0]);
    no.checked = true;
    expect(driver.choiceRefusal(['#yes', '#no'], ['#yes'], [])).toBe('had_something');
  });

  it('presses one choice, only when nothing but its own earlier presses is chosen', () => {
    const a = new FakeInput();
    const b = new FakeInput();
    const c = new FakeInput();
    group(a, b, c);
    const all = ['#a', '#b', '#c'];
    const driver = createStepDriver(page({ '#a': a, '#b': b, '#c': c }));
    expect(driver.pressOne(all, '#a', [], [])).toBe('filled');
    expect(a.presses).toBe(1);
    // The person, or the page, chose something in between: the next one is left.
    expect(driver.pressOne(all, '#b', [], [])).toBe('had_something');
    expect(driver.pressOne(all, '#b', ['#a'], [])).toBe('filled');
    c.checked = true;
    expect(driver.pressOne(all, '#a', ['#a', '#b'], [])).toBe('missing');
    expect([a.presses, b.presses, c.presses]).toEqual([1, 1, 0]);
  });

  it('passes on the refusal when the choice is not an answer choice', () => {
    const text = new FakeInput();
    text.attrs['type'] = 'text';
    text.parentElement = new FakeEl();
    const driver = createStepDriver(page({ '#t': text }));
    expect(driver.pressOne(['#t'], '#t', [], [])).toBe('not_a_choice');
    expect(text.presses).toBe(0);
  });

  it('says whether the page holds a password or code field', () => {
    expect(createStepDriver(page({})).hasAccountField()).toBe(false);
    expect(createStepDriver(page({ account: new FakeInput() })).hasAccountField()).toBe(true);
  });

  it('attaches a file only to an empty file field', () => {
    const empty = new FakeInput();
    const held = new FakeInput();
    held.files = { length: 1 };
    const driver = createStepDriver(page({ '#e': empty, '#h': held }));
    expect(driver.attachIfEmpty('#e', FILE)).toBe('filled');
    expect(empty.files?.length).toBe(1);
    expect(empty.events).toEqual(['input', 'change']);
    expect(driver.attachIfEmpty('#h', FILE)).toBe('had_something');
    expect(held.events).toEqual([]);
  });
});

describe('the watch script answers before it reads (T-754 AC 5)', () => {
  const spec = {
    system: 'workable',
    tenantOf: (url: URL) =>
      url.hostname === 'apply.workable.com'
        ? { tenant: url.pathname.split('/')[1] ?? '', job: null }
        : null,
    pageKind: () => 'form_step',
    stepId: () => 'one',
    keyFor: () => null,
  } as unknown as StepSpec;
  const pinned = { tenant: 'ours', job: null };

  it('says wrong_place for another tenant or host without touching the page', () => {
    const doc = { querySelector: vi.fn(() => null) };
    expect(watchPage(doc, 'https://apply.workable.com/other/j/1', spec, pinned)).toBe(
      'wrong_place',
    );
    expect(watchPage(doc, 'https://workable.example.com/ours/j/1', spec, pinned)).toBe(
      'wrong_place',
    );
    expect(doc.querySelector).not.toHaveBeenCalled();
  });

  it('says account as soon as a password or code field exists', () => {
    const doc = { querySelector: vi.fn(() => ({})) };
    expect(watchPage(doc, 'https://apply.workable.com/ours/j/1', spec, pinned)).toBe('account');
    expect(doc.querySelector).toHaveBeenCalledTimes(1);
  });
});
