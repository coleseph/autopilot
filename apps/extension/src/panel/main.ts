/** Side panel entry (T-408 §4). Built to panel.js; sidepanel.html loads it (no inline script). */
import type { PanelMessage } from '../messages.js';
import { startPanel } from './panel.js';

interface PanelChrome {
  readonly runtime: { sendMessage(msg: PanelMessage): Promise<unknown> };
  readonly tabs: {
    query(q: { active: true; lastFocusedWindow: true }): Promise<readonly { id?: number }[]>;
  };
}
declare const chrome: PanelChrome;

startPanel({
  document,
  send: (msg) => chrome.runtime.sendMessage(msg),
  activeTabId: async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tab?.id ?? null;
  },
});
