/** Content script entry for Lever pages (T-408 §7). Built to content/lever.js. */
import { leverSpec } from '@autopilot/ats-adapters';
import { startContent, type RuntimeLike } from './run.js';
import { startSend } from './send-click.js';

declare const chrome: { readonly runtime: RuntimeLike };

startSend(leverSpec, { document, runtime: chrome.runtime });
void startContent(leverSpec, {
  document,
  runtime: chrome.runtime,
  traceId: () => crypto.randomUUID(),
}).ready();
