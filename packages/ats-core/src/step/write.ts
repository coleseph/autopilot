/// <reference lib="dom" />
/**
 * Writing into a field that was just found empty (T-754 D6). These are the only assignments to a
 * control under `step/`, and the only events the bundle dispatches: `input` and `change`, on the
 * field itself, so a page's own framework sees the new content. Nothing here is asynchronous, builds
 * a keyboard, mouse, pointer or submit event, or moves the focus.
 */
import type { UploadFile } from '../driver/types.js';

function announce(el: Element): void {
  for (const type of ['input', 'change'] as const)
    el.dispatchEvent(new Event(type, { bubbles: true }));
}

/** Through the prototype's setter, so a framework that wraps the instance property sees it. */
export function writeText(el: HTMLInputElement | HTMLTextAreaElement, text: string): boolean {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called with an explicit this
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter === undefined) return false;
  setter.call(el, text);
  announce(el);
  return true;
}

export function writeOption(el: HTMLSelectElement, option: HTMLOptionElement): void {
  option.selected = true;
  announce(el);
}

export function writeFile(el: HTMLInputElement, file: UploadFile): void {
  const transfer = new DataTransfer();
  transfer.items.add(new File([file.bytes as BlobPart], file.name, { type: file.mimeType }));
  el.files = transfer.files;
  announce(el);
}
