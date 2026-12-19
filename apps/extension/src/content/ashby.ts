/** Content script entry for Ashby pages (T-408 §7). Built to content/ashby.js. */
import { ashbySpec } from '@autopilot/ats-adapters';
import { startContent, type RuntimeLike } from './run.js';

declare const chrome: { readonly runtime: RuntimeLike };

void startContent(ashbySpec, {
  document,
  runtime: chrome.runtime,
  traceId: () => crypto.randomUUID(),
}).ready();
