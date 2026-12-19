/// <reference lib="dom" />
/**
 * DOM BrowserDriver: runs inside the page (the extension content script). Uses the native
 * value setters and dispatches input/change events so framework-managed inputs (React, Vue)
 * see the change. It cannot screenshot; the extension background captures the tab instead.
 */
import { captureDomSnapshot } from '../dom/snapshot.js';
import type { BrowserDriver, UploadFile } from './types.js';

function one(doc: Document, selector: string): Element {
  const all = doc.querySelectorAll(selector);
  const el = all[0];
  if (all.length !== 1 || el === undefined)
    throw new Error(`selector matched ${all.length} elements`);
  return el;
}

function fire(el: Element, ...types: string[]) {
  for (const t of types) el.dispatchEvent(new Event(t, { bubbles: true }));
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  // The prototype's setter, so frameworks that wrap the instance property see the change.
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called with an explicit this
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
}

export function createDomDriver(doc: Document = document): BrowserDriver {
  return Object.freeze({
    runtime: 'extension' as const,
    snapshot() {
      return Promise.resolve(captureDomSnapshot(doc));
    },
    typeText(selector: string, value: string) {
      const el = one(doc, selector) as HTMLInputElement | HTMLTextAreaElement;
      el.focus();
      setNativeValue(el, value);
      fire(el, 'input', 'change');
      el.blur();
      return Promise.resolve();
    },
    selectOption(selector: string, label: string) {
      const el = one(doc, selector) as HTMLSelectElement;
      const want = label.replace(/\s+/g, ' ').trim();
      const opts = Array.from(el.options).filter(
        (o) => o.text.replace(/\s+/g, ' ').trim() === want,
      );
      if (opts.length !== 1 || !opts[0]) throw new Error('option not found');
      el.value = opts[0].value;
      fire(el, 'input', 'change');
      return Promise.resolve();
    },
    setChecked(selector: string, checked: boolean) {
      const el = one(doc, selector) as HTMLInputElement;
      if (el.checked !== checked) el.click();
      return Promise.resolve();
    },
    setFile(selector: string, file: UploadFile) {
      const el = one(doc, selector) as HTMLInputElement;
      const dt = new DataTransfer();
      dt.items.add(new File([file.bytes as BlobPart], file.name, { type: file.mimeType }));
      el.files = dt.files;
      fire(el, 'input', 'change');
      return Promise.resolve();
    },
    click(selector: string) {
      (one(doc, selector) as HTMLElement).click();
      return Promise.resolve();
    },
    screenshot() {
      return Promise.resolve(null);
    },
  });
}
