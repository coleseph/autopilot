/// <reference lib="dom" />
/**
 * The step driver (T-754 D3, D6): what the step bundle can do to a page. It has no `click(selector)`
 * and no way to reach a button. Every write is preceded, in the same synchronous call, by a check
 * that the field is empty; a field that holds anything is left exactly as it was.
 */
import { captureDomSnapshot, type DomSnapshot } from '../dom/snapshot.js';
import type { UploadFile } from '../driver/types.js';
import { fileIsEmpty, groupIsEmpty, selectIsEmpty, textIsEmpty } from './is-empty.js';
import { ACCOUNT_SELECTOR } from './page-kind.js';
import { pressChoice, pressRefusal, type PressRefusal } from './press-choice.js';
import { writeFile, writeOption, writeText } from './write.js';

export type WriteOutcome = 'filled' | 'had_something' | 'missing' | 'option_missing' | PressRefusal;

export interface StepDriver {
  snapshot(): DomSnapshot;
  typeIfEmpty(selector: string, text: string): WriteOutcome;
  selectIfEmpty(selector: string, label: string): WriteOutcome;
  /** True when the page holds a password or code field. Asked before anything else is read. */
  hasAccountField(): boolean;
  /**
   * Whether every one of `targets` could be pressed now: the group is empty and no target is
   * refused. Presses nothing. Null means yes.
   */
  choiceRefusal(
    members: readonly string[],
    targets: readonly string[],
    navMarkers: readonly string[],
  ): WriteOutcome | null;
  /**
   * Presses one choice, only when no member of its group is chosen other than the ones this fill
   * pressed before (`pressed`). The caller reads the page again before the next one (D4).
   */
  pressOne(
    members: readonly string[],
    target: string,
    pressed: readonly string[],
    navMarkers: readonly string[],
  ): WriteOutcome;
  attachIfEmpty(selector: string, file: UploadFile): WriteOutcome;
}

const tidy = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase();

function one<T extends Element>(doc: Document, selector: string, kind: new () => T): T | null {
  let all: NodeListOf<Element>;
  try {
    all = doc.querySelectorAll(selector);
  } catch {
    return null;
  }
  const el = all[0];
  return all.length === 1 && el instanceof kind ? el : null;
}

/** The field a choice belongs to: its group, else its label, else its parent. */
function fieldOf(el: Element): Element {
  return (
    el.closest('fieldset,[role="radiogroup"],[role="group"],[role="listbox"]') ??
    el.closest('label') ??
    el.parentElement ??
    el
  );
}

type Inputs = (selectors: readonly string[]) => HTMLInputElement[] | null;

/** The two choice calls: check every target without pressing, then press one at a time. */
function choices(doc: Document, inputs: Inputs): Pick<StepDriver, 'choiceRefusal' | 'pressOne'> {
  return {
    choiceRefusal(members, targets, navMarkers): WriteOutcome | null {
      const group = inputs(members);
      const wanted = inputs(targets);
      if (group === null || wanted === null || wanted.length === 0) return 'missing';
      if (!groupIsEmpty(group)) return 'had_something';
      for (const el of wanted) {
        const refusal = pressRefusal(el, fieldOf(el), navMarkers);
        if (refusal !== null) return refusal;
      }
      return null;
    },
    pressOne(members, target, pressed, navMarkers): WriteOutcome {
      const others = inputs(members.filter((m) => !pressed.includes(m)));
      const el = inputs([target])?.[0];
      if (others === null || el === undefined || pressed.includes(target)) return 'missing';
      if (!groupIsEmpty(others)) return 'had_something';
      return pressChoice(el, fieldOf(el), navMarkers) ?? 'filled';
    },
  };
}

export function createStepDriver(doc: Document = document): StepDriver {
  const view = doc.defaultView ?? window;
  const inputs = (selectors: readonly string[]): HTMLInputElement[] | null => {
    const els = selectors.map((s) => one(doc, s, view.HTMLInputElement));
    return els.every((e) => e !== null) ? els : null;
  };
  return Object.freeze({
    snapshot: () => captureDomSnapshot(doc),
    typeIfEmpty(selector: string, text: string): WriteOutcome {
      const el =
        one(doc, selector, view.HTMLInputElement) ?? one(doc, selector, view.HTMLTextAreaElement);
      if (el === null) return 'missing';
      if (!textIsEmpty(el)) return 'had_something';
      return writeText(el, text) ? 'filled' : 'missing';
    },
    selectIfEmpty(selector: string, label: string): WriteOutcome {
      const el = one(doc, selector, view.HTMLSelectElement);
      if (el === null) return 'missing';
      if (!selectIsEmpty(el)) return 'had_something';
      const want = tidy(label);
      const matches = Array.from(el.options).filter((o) => !o.disabled && tidy(o.text) === want);
      const option = matches[0];
      if (matches.length !== 1 || option === undefined) return 'option_missing';
      writeOption(el, option);
      return 'filled';
    },
    hasAccountField(): boolean {
      return doc.querySelector(ACCOUNT_SELECTOR) !== null;
    },
    ...choices(doc, inputs),
    attachIfEmpty(selector: string, file: UploadFile): WriteOutcome {
      const el = one(doc, selector, view.HTMLInputElement);
      if (el === null) return 'missing';
      if (!fileIsEmpty(el)) return 'had_something';
      writeFile(el, file);
      return 'filled';
    },
  });
}
