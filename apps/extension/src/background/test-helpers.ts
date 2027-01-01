/** In-memory fakes of the Chrome API slice for background tests. */
import { webcrypto } from 'node:crypto';
import type { ChromeApi, MessageSender, SessionStorageArea, StorageArea } from './chrome.js';
import type { CryptoLike } from './pkce.js';

export const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
export const EXT_VERSION = '1.4.0';
export const PANEL_URL = `chrome-extension://${EXT_ID}/sidepanel.html`;

export function fakeArea(): StorageArea & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  const keysOf = (k: string | readonly string[]) => (typeof k === 'string' ? [k] : [...k]);
  return {
    data,
    get: (k) =>
      Promise.resolve(
        Object.fromEntries(
          keysOf(k)
            .filter((x) => data.has(x))
            .map((x) => [x, data.get(x)]),
        ),
      ),
    set: (items) => {
      for (const [k, v] of Object.entries(items)) data.set(k, structuredClone(v));
      return Promise.resolve();
    },
    remove: (k) => {
      for (const x of keysOf(k)) data.delete(x);
      return Promise.resolve();
    },
  };
}

export function fakeSession(): SessionStorageArea & {
  data: Map<string, unknown>;
  levels: string[];
} {
  const area = fakeArea();
  const levels: string[] = [];
  return {
    ...area,
    levels,
    setAccessLevel: ({ accessLevel }) => {
      levels.push(accessLevel);
      return Promise.resolve();
    },
  };
}

export type Listener = (
  msg: unknown,
  sender: MessageSender,
  respond: (r: unknown) => void,
) => boolean | undefined;

export function fakeChrome(
  launch: (opts: { url: string; interactive: boolean }) => Promise<string | undefined> = () =>
    Promise.resolve(undefined),
  tabMessages: (tabId: number, msg: unknown, opts?: object) => Promise<unknown> = () =>
    Promise.reject(new Error('no content script')),
) {
  const listeners: Listener[] = [];
  const opened: string[] = [];
  const closed: number[] = [];
  const alarms: ((alarm: { readonly name: string }) => void)[] = [];
  const notices: unknown[] = [];
  const session = fakeSession();
  const local = fakeArea();
  const chrome: ChromeApi = {
    runtime: {
      id: EXT_ID,
      getURL: (p) => `chrome-extension://${EXT_ID}/${p}`,
      getManifest: () => ({ version: EXT_VERSION }),
      sendMessage: (msg) => {
        notices.push(msg);
        return Promise.resolve(undefined);
      },
      onMessage: {
        addListener: (cb) => {
          listeners.push(cb);
        },
      },
    },
    storage: { session, local },
    identity: { launchWebAuthFlow: launch },
    tabs: {
      sendMessage: (tabId, msg, opts) => tabMessages(tabId, msg, opts),
      create: ({ url }) => {
        opened.push(url);
        return Promise.resolve({ id: 100 + opened.length });
      },
      remove: (tabId) => {
        closed.push(tabId);
        return Promise.resolve();
      },
      group: () => Promise.resolve(1),
    },
    tabGroups: { update: () => Promise.resolve({}) },
    windows: { getLastFocused: () => Promise.resolve({ id: 1 }) },
    alarms: {
      get: () => Promise.resolve(undefined),
      create: () => Promise.resolve(),
      onAlarm: {
        addListener: (cb) => {
          alarms.push(cb);
        },
      },
    },
    sidePanel: { setPanelBehavior: () => Promise.resolve() },
  };
  return { chrome, listeners, session, local, opened, closed, alarms, notices };
}

export const testCrypto = webcrypto as unknown as CryptoLike;

export const contentSender = (over: Partial<MessageSender> = {}): MessageSender => ({
  id: EXT_ID,
  url: 'https://boards.greenhouse.io/acme/jobs/123',
  frameId: 0,
  documentId: 'doc-1',
  tab: { id: 7, url: 'https://boards.greenhouse.io/acme/jobs/123' },
  ...over,
});

export const panelSender = (over: Partial<MessageSender> = {}): MessageSender => ({
  id: EXT_ID,
  url: PANEL_URL,
  ...over,
});

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export const errorBody = (code: string) => ({ error: { code, message: code, traceId: 't' } });

export const urlOf = (input: string | URL | Request): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
