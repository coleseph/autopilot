/** Content script entry for Greenhouse pages (T-408 §7). Built to content/greenhouse.js. */
import { greenhouseSpec } from '@autopilot/ats-adapters';
import { startContent, type RuntimeLike } from './run.js';

declare const chrome: { readonly runtime: RuntimeLike };

void startContent(greenhouseSpec, {
  document,
  runtime: chrome.runtime,
  traceId: () => crypto.randomUUID(),
}).ready();
