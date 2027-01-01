/**
 * Service worker entry (T-408). Built to background.js. The build target and origins are fixed at
 * build time (esbuild `define`), so nothing at runtime can point the extension at another API.
 */
import { readBuildTarget } from '@autopilot/ats-core';
import { BUILD_TARGETS, type BuildTarget } from '../hosts.js';
import type { ChromeApi } from './chrome.js';
import { startBackground } from './index.js';
import { stepChromeOf } from './step-fill/chrome.js';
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
  // Only a build that ships a step script has `scripting` (T-754 part 4).
  stepChromeOf(chrome),
);

// End-to-end tests drive the panel's messages from outside the browser (a real side panel cannot be
// opened headlessly). Only the `test` build has this; prod and staging builds drop the branch.
if (__AUTOPILOT_BUILD_TARGET__ === 'test') {
  (globalThis as { __autopilotTest?: unknown }).__autopilotTest = background;
}
