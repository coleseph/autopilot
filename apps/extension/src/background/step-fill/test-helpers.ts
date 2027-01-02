/** Fakes for the step-fill background tests: a Chrome slice and an API that records every call. */
import type { AuthedApi } from '../api.js';
import { EXT_ID, fakeArea } from '../test-helpers.js';
import type { StepChromeApi } from './chrome.js';

export const APP_ORIGIN = 'https://app.autopilot.example';
export const FORM_URL = 'http://127.0.0.1/step-fixture/FixtureCo/123';
export const SESSION_ID = '0190a0b0-0000-7000-8000-0000000054a1';
export const APP_ID = '0190a0b0-0000-7000-8000-0000000054a2';
export const PANEL = `chrome-extension://${EXT_ID}/sidepanel.html`;
export const SAVED_KEY = 'q1:single:are you over 18:abc.2';

export interface Call {
  readonly id: string;
  readonly args: unknown;
}

type Handler = (args: unknown) => unknown;

export const OPEN_OK = {
  allowed: true,
  sessionId: SESSION_ID,
  applicationId: APP_ID,
  system: 'smartrecruiters',
  tenant: 'FixtureCo',
  jobRef: '123',
  notice: { version: 'fill-notice-v1', seen: true },
  savedQuestionKeys: [SAVED_KEY],
};

export function fakeApi(over: Record<string, Handler> = {}) {
  const calls: Call[] = [];
  const handlers: Record<string, Handler> = {
    'extension.step_fill_open': () => OPEN_OK,
    'extension.step_fill_values': () => ({
      allowed: true,
      answers: [{ key: 'contact.first_name', value: 'Ada' }],
      questions: [{ key: SAVED_KEY, value: 'Yes' }],
      withheld: [],
    }),
    'extension.step_fill_result': () => ({ stepNo: 1 }),
    'extension.step_fill_ended': () => ({ ended: true }),
    'extension.step_fill_notice': () => ({ seen: true }),
    'extension.step_fill_permission': () => ({ recorded: true }),
    'extension.step_fill_confirmed': () => ({ state: 'submitted', changed: true }),
    ...over,
  };
  const api: AuthedApi = {
    call: (contract, ...args) => {
      calls.push({ id: contract.id, args: args[0] });
      const h = handlers[contract.id];
      if (h === undefined) return Promise.reject(new Error(`no handler ${contract.id}`));
      try {
        return Promise.resolve(h(args[0]) as never);
      } catch (err) {
        return Promise.reject(err as Error);
      }
    },
  };
  return { api, calls, ids: () => calls.map((c) => c.id) };
}

export interface TabScript {
  (msg: { type: string }, injected: readonly string[]): unknown;
}

/** A tab that holds one page; the test moves it, grants or removes its site and plays its script. */
export function fakeStepChrome(script: TabScript) {
  const events: string[] = [];
  const injected: string[] = [];
  const granted = new Set<string>(['http://127.0.0.1/*']);
  const tab = { url: FORM_URL as string | undefined };
  const listeners = {
    updated: [] as ((tabId: number, c: { status?: string }) => void)[],
    removed: [] as ((tabId: number) => void)[],
    permRemoved: [] as ((p: { origins?: readonly string[] }) => void)[],
  };
  const sent: unknown[] = [];
  const chrome: StepChromeApi = {
    runtime: {
      id: EXT_ID,
      getURL: (p) => `chrome-extension://${EXT_ID}/${p}`,
      sendMessage: (m) => {
        sent.push(m);
        return Promise.resolve(undefined);
      },
    },
    storage: { session: fakeArea() },
    scripting: {
      executeScript: (o) => {
        events.push(`inject:${o.files.join(',')}:${o.world}:${o.target.frameIds.join(',')}`);
        injected.push(...o.files);
        return Promise.resolve([]);
      },
    },
    permissions: {
      contains: (p) => {
        events.push(`contains:${p.origins.join(',')}`);
        return Promise.resolve(p.origins.every((o) => granted.has(o)));
      },
      onRemoved: { addListener: (cb) => listeners.permRemoved.push(cb) },
    },
    tabs: {
      get: () => Promise.resolve({ id: 7, ...(tab.url === undefined ? {} : { url: tab.url }) }),
      sendMessage: (_tabId, msg) => {
        events.push(`message:${(msg as { type: string }).type}`);
        return Promise.resolve(script(msg as { type: string }, injected));
      },
      onUpdated: { addListener: (cb) => listeners.updated.push(cb) },
      onRemoved: { addListener: (cb) => listeners.removed.push(cb) },
    },
  };
  /** Pages opened with chrome.tabs.create, through the controller's openTab. */
  const opened: string[] = [];
  const openTab = (url: string) => {
    opened.push(url);
    return Promise.resolve();
  };
  return { chrome, events, injected, granted, tab, listeners, sent, opened, openTab };
}

export const PLAN_OK = {
  ok: true,
  answerKeys: ['contact.first_name'],
  questionKeys: [SAVED_KEY],
  yours: [{ label: 'Your secret question', required: true, why: 'unknown' }],
};

export const FILL_OK = {
  status: 'filled',
  counts: { filled: 2, hadSomething: 1, yours: 1, never: 1 },
  filledKeys: ['contact.first_name', SAVED_KEY],
};

/** A step script that plans and fills as told, and a watch script that says `kind`. */
export function playing(plan: unknown = PLAN_OK, fill: unknown = FILL_OK, kind = 'confirmation') {
  return (msg: { type: string }) => {
    if (msg.type === 'step.plan') return plan;
    if (msg.type === 'step.fill') return fill;
    if (msg.type === 'watch.ask') return { kind };
    return undefined;
  };
}

export const flush = () => new Promise((r) => setTimeout(r, 0));
