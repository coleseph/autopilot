/**
 * BrowserDriver (doc 04 section 6): the only way the framework touches a page. Two
 * implementations: `createDomDriver` (extension content script, in the user's browser) and
 * `createPlaywrightDriver` (Auto runner). Executors address elements only by selectors taken
 * from a snapshot of the same page, and only for fields named in the reviewed plan.
 */
import type { DomSnapshot } from '../dom/snapshot.js';

export interface UploadFile {
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface BrowserDriver {
  readonly runtime: 'extension' | 'playwright';
  snapshot(): Promise<DomSnapshot>;
  typeText(selector: string, value: string): Promise<void>;
  /** Select the `<option>` whose visible text is `label`. */
  selectOption(selector: string, label: string): Promise<void>;
  setChecked(selector: string, checked: boolean): Promise<void>;
  setFile(selector: string, file: UploadFile): Promise<void>;
  click(selector: string): Promise<void>;
  /** Full-page screenshot with the given elements masked; null when the runtime cannot take one. */
  screenshot(maskSelectors: readonly string[]): Promise<Uint8Array | null>;
}
