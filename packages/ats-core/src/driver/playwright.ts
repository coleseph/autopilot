/**
 * Playwright BrowserDriver (Auto runner, fixture e2e). Structural types keep Playwright out of
 * this package's dependencies; a Playwright `Page` fits. Install `installRouteGuard` on the
 * context first in every non-prod run (T-008).
 */
import { captureDomSnapshot, type DomSnapshot } from '../dom/snapshot.js';
import type { BrowserDriver, UploadFile } from './types.js';

export interface PlaywrightPageLike<L = unknown> {
  evaluate<R>(fn: () => R): Promise<R>;
  fill(selector: string, value: string): Promise<void>;
  selectOption(selector: string, values: { label: string }): Promise<string[]>;
  setChecked(selector: string, checked: boolean): Promise<void>;
  setInputFiles(
    selector: string,
    files: { name: string; mimeType: string; buffer: Buffer },
  ): Promise<void>;
  click(selector: string): Promise<void>;
  waitForLoadState(state?: 'load' | 'domcontentloaded' | 'networkidle'): Promise<void>;
  locator(selector: string): L;
  screenshot(options: { fullPage: boolean; mask: L[]; animations: 'disabled' }): Promise<Buffer>;
}

export function createPlaywrightDriver<L>(page: PlaywrightPageLike<L>): BrowserDriver {
  return Object.freeze({
    runtime: 'playwright' as const,
    async snapshot(): Promise<DomSnapshot> {
      await page.waitForLoadState('load');
      return page.evaluate(captureDomSnapshot);
    },
    async typeText(selector: string, value: string) {
      await page.fill(selector, value);
    },
    async selectOption(selector: string, label: string) {
      await page.selectOption(selector, { label });
    },
    async setChecked(selector: string, checked: boolean) {
      await page.setChecked(selector, checked);
    },
    async setFile(selector: string, file: UploadFile) {
      await page.setInputFiles(selector, {
        name: file.name,
        mimeType: file.mimeType,
        buffer: Buffer.from(file.bytes),
      });
    },
    async click(selector: string) {
      await page.click(selector);
      await page.waitForLoadState('load');
    },
    async screenshot(maskSelectors: readonly string[]) {
      const shot = await page.screenshot({
        fullPage: true,
        mask: maskSelectors.map((s) => page.locator(s)),
        animations: 'disabled',
      });
      return new Uint8Array(shot);
    },
  });
}
