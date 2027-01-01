/// <reference lib="dom" />
/**
 * The step driver (T-754 D3, D6): what the step bundle can do to a page. It has no `click(selector)`
 * and no way to reach a button. Every write is preceded, in the same synchronous call, by a check
 * that the field is empty; a field that holds anything is left exactly as it was.
 */
import { captureDomSnapshot, type DomSnapshot } from '../dom/snapshot.js';
import type { UploadFile } from '../driver/types.js';
import { fileIsEmpty, groupIsEmpty, selectIsEmpty, textIsEmpty } from './is-empty.js';
import { pressChoice, type PressRefusal } from './press-choice.js';
import { writeFile, writeOption, writeText } from './write.js';

export type WriteOutcome = 'filled' | 'had_something' | 'missing' | 'option_missing' | PressRefusal;

export interface StepDriver {
  snapshot(): DomSnapshot;
  typeIfEmpty(selector: string, text: string): WriteOutcome;
  selectIfEmpty(selector: string, label: string): WriteOutcome;
  /** Presses `targets` of a group, only when no member of the group is chosen. */
  chooseIfEmpty(
    members: readonly string[],
    targets: readonly string[],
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
    chooseIfEmpty(
      members: readonly string[],
      targets: readonly string[],
      navMarkers: readonly string[],
    ): WriteOutcome {
      const group = inputs(members);
      const wanted = inputs(targets);
      if (group === null || wanted === null || wanted.length === 0) return 'missing';
      if (!groupIsEmpty(group)) return 'had_something';
      for (const el of wanted) {
        const refusal = pressChoice(el, fieldOf(el), navMarkers);
        if (refusal !== null) return refusal;
      }
      return 'filled';
    },
    attachIfEmpty(selector: string, file: UploadFile): WriteOutcome {
      const el = one(doc, selector, view.HTMLInputElement);
      if (el === null) return 'missing';
      if (!fileIsEmpty(el)) return 'had_something';
      writeFile(el, file);
      return 'filled';
    },
  });
}
