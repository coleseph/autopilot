import { describe, expect, it, vi } from 'vitest';
import {
  accessibleNames,
  isNavigationName,
  pressChoice,
  pressRefusal,
  type ChoiceNode,
} from './press-choice.js';

interface NodeInit {
  tag: string;
  attrs?: Record<string, string>;
  text?: string;
  parent?: ChoiceNode | null;
  labels?: string[];
  byId?: Record<string, string>;
}

function node(init: NodeInit): ChoiceNode & { click: ReturnType<typeof vi.fn> } {
  const attrs = init.attrs ?? {};
  return {
    tagName: init.tag,
    parentElement: init.parent ?? null,
    getAttribute: (name: string) => attrs[name] ?? null,
    textContent: init.text ?? '',
    ownerDocument: {
      getElementById: (id: string) =>
        init.byId?.[id] === undefined ? null : { textContent: init.byId[id] ?? null },
    },
    labels: (init.labels ?? []).map((t) => ({ textContent: t })),
    click: vi.fn<() => void>(),
  };
}

const body = node({ tag: 'BODY' });
const form = node({ tag: 'FORM', parent: body });
const field = node({ tag: 'FIELDSET', parent: form });
const radio = (over: Partial<NodeInit> = {}) =>
  node({ tag: 'INPUT', attrs: { type: 'radio' }, parent: field, labels: ['Yes'], ...over });

describe('the one press: an answer choice only (T-754 AC 1)', () => {
  it('presses a radio, a checkbox and an ARIA choice inside the field', () => {
    for (const el of [
      radio(),
      radio({ attrs: { type: 'checkbox' } }),
      node({ tag: 'DIV', attrs: { role: 'option' }, parent: field, text: 'Remote' }),
      node({ tag: 'SPAN', attrs: { role: 'switch' }, parent: field, text: 'Willing to relocate' }),
    ]) {
      expect(pressChoice(el, field)).toBeNull();
      expect(el.click).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    ['a submit button', node({ tag: 'BUTTON', attrs: { type: 'submit' }, parent: field })],
    [
      'a button dressed as an option',
      node({ tag: 'BUTTON', attrs: { role: 'option' }, parent: field }),
    ],
    [
      'a button dressed as a radio',
      node({ tag: 'BUTTON', attrs: { role: 'radio' }, parent: field }),
    ],
    [
      'a link dressed as an option',
      node({ tag: 'A', attrs: { role: 'option', href: '/next' }, parent: field }),
    ],
    ['a submit input', node({ tag: 'INPUT', attrs: { type: 'submit' }, parent: field })],
    ['an image input', node({ tag: 'INPUT', attrs: { type: 'image' }, parent: field })],
    ['a text input', node({ tag: 'INPUT', attrs: { type: 'text' }, parent: field })],
    ['a plain div', node({ tag: 'DIV', parent: field })],
    ['a role=button', node({ tag: 'DIV', attrs: { role: 'button' }, parent: field })],
  ])('never presses %s', (_what, el) => {
    expect(pressChoice(el, field)).not.toBeNull();
    expect(el.click).not.toHaveBeenCalled();
  });

  it('refuses a choice inside a link, a button or a summary, at any depth and above the field', () => {
    for (const tag of ['A', 'BUTTON', 'SUMMARY']) {
      const wrap = node({ tag, parent: field });
      const deep = node({ tag: 'SPAN', parent: node({ tag: 'DIV', parent: wrap }) });
      const inside = radio({ parent: deep });
      expect(pressRefusal(inside, field)).toBe('inside_link_or_button');
    }
    // The activating ancestor sits above the field: the click still travels to it.
    const link = node({ tag: 'A', attrs: { href: '/apply/next' }, parent: body });
    const outerField = node({ tag: 'FIELDSET', parent: link });
    expect(pressRefusal(radio({ parent: outerField }), outerField)).toBe('inside_link_or_button');
    const roleButton = node({ tag: 'DIV', attrs: { role: 'button' }, parent: body });
    const f2 = node({ tag: 'DIV', parent: roleButton });
    expect(pressRefusal(radio({ parent: f2 }), f2)).toBe('inside_link_or_button');
  });

  it('refuses a choice outside the field being filled', () => {
    const other = node({ tag: 'FIELDSET', parent: form });
    const el = radio({ parent: other });
    expect(pressChoice(el, field)).toBe('outside_field');
    expect(el.click).not.toHaveBeenCalled();
  });

  it('refuses a choice whose accessible name is a navigation word, however it is named', () => {
    const cases = [
      radio({ labels: ['Next'] }),
      radio({ labels: [], attrs: { type: 'radio', 'aria-label': 'Continue' } }),
      radio({ labels: [], attrs: { type: 'radio', title: 'Submit application' } }),
      radio({ labels: [], attrs: { type: 'radio', value: 'Save' } }),
      radio({
        labels: ['Yes'],
        attrs: { type: 'radio', 'aria-labelledby': 'a b' },
        byId: { a: 'Continue', b: 'to the next step' },
      }),
      node({ tag: 'DIV', attrs: { role: 'option' }, parent: field, text: 'Apply now' }),
      node({ tag: 'DIV', attrs: { role: 'checkbox' }, parent: field, text: 'Save and continue' }),
    ];
    for (const el of cases) {
      expect(pressChoice(el, field)).toBe('navigation_name');
      expect(el.click).not.toHaveBeenCalled();
    }
  });

  it('a radio whose aria-labelledby name is "Continue" is not pressed (W2 condition 4)', () => {
    const el = radio({
      labels: ['Yes'],
      attrs: { type: 'radio', 'aria-labelledby': 'lbl' },
      byId: { lbl: 'Continue' },
    });
    expect(accessibleNames(el)).toContain('continue');
    expect(pressChoice(el, field)).toBe('navigation_name');
  });

  it("the adapter's own markers count as navigation words", () => {
    const el = radio({ labels: ['Weiter'] });
    expect(pressChoice(el, field, ['Weiter'])).toBe('navigation_name');
  });

  it('an answer that only contains such a word later on is still an answer', () => {
    expect(isNavigationName('Yes, I can continue working remotely')).toBe(false);
    expect(isNavigationName('Completed')).toBe(false);
    expect(isNavigationName('Next')).toBe(true);
    expect(isNavigationName('Next step')).toBe(true);
    expect(isNavigationName('  SUBMIT ')).toBe(true);
  });

  it('sees a link or button through a slot and a shadow root', () => {
    const link = node({ tag: 'A', parent: body });
    // The choice sits in a shadow tree whose host is inside the link.
    const host = node({ tag: 'X-CHOICES', parent: link });
    const field: ChoiceNode = { ...node({ tag: 'FIELDSET' }), getRootNode: () => ({ host }) };
    const inShadow = node({ tag: 'INPUT', attrs: { type: 'radio' }, parent: field });
    expect(pressRefusal(inShadow, field)).toBe('inside_link_or_button');

    // The choice is slotted into a button's slot; its own parent is harmless.
    const button = node({ tag: 'BUTTON', parent: body });
    const slot = node({ tag: 'SLOT', parent: button });
    const plain = node({ tag: 'FIELDSET', parent: body });
    const slotted: ChoiceNode = {
      ...node({ tag: 'INPUT', attrs: { type: 'checkbox' }, parent: plain }),
      assignedSlot: slot,
    };
    expect(pressRefusal(slotted, plain)).not.toBeNull();

    // A shadow tree with nothing activating above it is fine.
    const calm = node({ tag: 'X-CHOICES', parent: form });
    const calmField: ChoiceNode = {
      ...node({ tag: 'FIELDSET' }),
      getRootNode: () => ({ host: calm }),
    };
    const ok = node({ tag: 'INPUT', attrs: { type: 'radio' }, parent: calmField });
    expect(pressRefusal(ok, calmField)).toBeNull();
  });
});
