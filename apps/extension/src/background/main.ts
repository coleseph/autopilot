/**
 * Service worker entry (T-408). Built to background.js. The build target and origins are fixed at
 * build time (esbuild `define`), so nothing at runtime can point the extension at another API.
 */
import { readBuildTarget } from '@autopilot/ats-core';
import { BUILD_TARGETS, type BuildTarget } from '../hosts.js';
import type { ChromeApi } from './chrome.js';
import { startBackground } from './index.js';
import type { CryptoLike } from './pkce.js';

declare const __AUTOPILOT_API_ORIGIN__: string;
declare const __AUTOPILOT_APP_ORIGIN__: string;
declare const __AUTOPILOT_FILES_ORIGIN__: string;
declare const __AUTOPILOT_BUILD_TARGET__: string;
declare const chrome: ChromeApi;

const target = readBuildTarget();
if (!(BUILD_TARGETS as readonly string[]).includes(target)) throw new Error('unknown build target');

const background = startBackground(
  chrome,
  {
    target: target as BuildTarget,
    apiOrigin: __AUTOPILOT_API_ORIGIN__,
    appOrigin: __AUTOPILOT_APP_ORIGIN__,
    filesOrigin: __AUTOPILOT_FILES_ORIGIN__,
  },
  { fetch: (input, init) => fetch(input, init), crypto: crypto as unknown as CryptoLike },
);

// Test builds only (the constant is replaced at build time, so the branch and the name are absent
// from dev, staging and prod bundles; bundle.test.ts pins that). The browser e2e uses it to send
// panel messages, because a side panel cannot be opened from Playwright and a panel page opened
// as a tab is (correctly) refused as a content sender.
if (__AUTOPILOT_BUILD_TARGET__ === 'test') {
  (globalThis as Record<string, unknown>)['__autopilotTestPanel'] = (raw: unknown) =>
    background.handle(raw, { id: chrome.runtime.id, url: chrome.runtime.getURL('sidepanel.html') });
}
