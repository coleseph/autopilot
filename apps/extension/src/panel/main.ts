/** Side panel entry (T-408 §4). Built to panel.js; sidepanel.html loads it (no inline script). */
import type { PanelMessage } from '../messages.js';
import { startPanel } from './panel.js';
import { startStepPanel, type StepPanelRequest } from './step-panel.js';

interface PanelChrome {
  readonly runtime: {
    readonly id: string;
    sendMessage(msg: PanelMessage | StepPanelRequest): Promise<unknown>;
    readonly onMessage: {
      addListener(cb: (msg: unknown, sender: { id?: string; tab?: object }) => void): void;
    };
  };
  readonly permissions: {
    request(p: { origins: readonly string[] }): Promise<boolean>;
  };
  readonly tabs: {
    query(q: { active: true; lastFocusedWindow: true }): Promise<readonly { id?: number }[]>;
  };
}
declare const chrome: PanelChrome;

const activeTabId = async () => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab?.id ?? null;
};

// T-754: systems where the person sends. The background answers `none` on every other page.
const step = startStepPanel({
  document,
  send: (msg) => chrome.runtime.sendMessage(msg),
  activeTabId,
  requestPermission: (origins) => chrome.permissions.request({ origins }),
});

startPanel({
  document,
  send: (msg) => chrome.runtime.sendMessage(msg),
  activeTabId,
  onBackground: (cb) => {
    // Only this extension's background: a content script's message carries its tab.
    chrome.runtime.onMessage.addListener((msg, sender) => {
      if (sender.id !== chrome.runtime.id || sender.tab !== undefined) return;
      if ((msg as { type?: unknown } | null)?.type === 'step.changed') void step.refresh();
      else cb(msg);
    });
  },
});
