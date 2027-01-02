/**
 * The watch script (T-754 D17, section 3 step 7): injected after a fill, when the session's tab has
 * loaded a new page. It answers one message of its own background, `watch.ask`, with the kind of
 * page this is and nothing else: no address, title or text. It checks its own address against the
 * pinned tenant first and looks for password and code fields before reading the page. It writes
 * nothing, presses nothing and leaves nothing behind.
 */
import { watchPage, type StepSpec } from '@autopilot/ats-core/step';
import { isWatchMessage, type ScriptChrome } from './wire.js';

const FLAG = '__autopilotWatchScript';

export interface WatchEnv {
  readonly chrome: ScriptChrome;
  readonly document: Document;
  href(): string;
  readonly spec: StepSpec;
}

export function startWatchScript(env: WatchEnv): void {
  const g = globalThis as Record<string, unknown>;
  if (g[FLAG] === true) return;
  g[FLAG] = true;
  env.chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (sender.id !== env.chrome.runtime.id || sender.tab !== undefined) return undefined;
    if (!isWatchMessage(msg)) return undefined;
    respond({ kind: watchPage(env.document, env.href(), env.spec, msg.pinned) });
    return undefined;
  });
}
