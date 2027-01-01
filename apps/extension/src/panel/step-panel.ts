/**
 * The side panel's part for systems where the person sends (T-754 part 4, mock-up page 14). It
 * asks the background what to show for the tab in front and never talks to a page. The site's
 * permission is asked here, inside the person's own press, with the origins the background named:
 * the browser refuses `permissions.request` outside a press. Every string is written with
 * `textContent`.
 */
import {
  STEP_TEXT,
  pressViewOf,
  refusalText,
  stepStateOf,
  type StepStateReply,
} from './step-view.js';

export type StepPanelRequest =
  | { readonly type: 'step.state'; readonly tabId: number }
  | { readonly type: 'step.permission'; readonly tabId: number; readonly granted: boolean }
  | { readonly type: 'step.press'; readonly tabId: number }
  | { readonly type: 'step.notice'; readonly tabId: number }
  | { readonly type: 'step.stop'; readonly tabId: number }
  | { readonly type: 'step.reportSent'; readonly tabId: number };

export interface StepPanelEnv {
  readonly document: Document;
  send(msg: StepPanelRequest): Promise<unknown>;
  activeTabId(): Promise<number | null>;
  /** `chrome.permissions.request`, called in the click itself. */
  requestPermission(origins: readonly string[]): Promise<boolean>;
}

interface Els {
  readonly section: HTMLElement;
  readonly text: HTMLElement;
  readonly allow: HTMLButtonElement;
  readonly fill: HTMLButtonElement;
  readonly notice: HTMLElement;
  readonly agree: HTMLButtonElement;
  readonly yours: HTMLElement;
  readonly watching: HTMLElement;
  readonly stop: HTMLButtonElement;
  readonly asked: HTMLElement;
  readonly yes: HTMLButtonElement;
  readonly notYet: HTMLButtonElement;
  readonly unsure: HTMLButtonElement;
}

function elements(doc: Document): Els {
  const el = (id: string): HTMLElement => {
    const e = doc.getElementById(id);
    if (e === null) throw new Error(`panel element #${id} missing`);
    return e;
  };
  const b = (id: string) => el(id) as HTMLButtonElement;
  return {
    section: el('step'),
    text: el('step-text'),
    allow: b('step-allow'),
    fill: b('step-fill'),
    notice: el('step-notice'),
    agree: b('step-agree'),
    yours: el('step-yours'),
    watching: el('step-watching'),
    stop: b('step-stop'),
    asked: el('step-asked'),
    yes: b('step-yes'),
    notYet: b('step-not-yet'),
    unsure: b('step-unsure'),
  };
}

function show(e: Els, s: StepStateReply): void {
  e.section.hidden = s.kind === 'none';
  e.allow.hidden = s.kind !== 'ask';
  e.fill.hidden = s.kind !== 'ready';
  e.notice.hidden = true;
  const ready = s.kind === 'ready' ? s : null;
  e.watching.hidden = ready?.watching !== true;
  e.stop.hidden = ready?.watching !== true;
  e.asked.hidden = ready?.askSent !== true;
  if (s.kind === 'not_yet') e.text.textContent = STEP_TEXT.notYet(s.system);
  else if (s.kind === 'ask') e.text.textContent = `${STEP_TEXT.ask(s.system)} ${STEP_TEXT.askNote}`;
  else if (s.kind === 'ready') e.text.textContent = STEP_TEXT.ready;
  e.watching.textContent = STEP_TEXT.watching;
  e.asked.firstElementChild?.replaceChildren(STEP_TEXT.askSent);
}

interface Ui {
  readonly e: Els;
  readonly env: StepPanelEnv;
  state: StepStateReply;
  onTab<T>(run: (tabId: number) => Promise<T>): Promise<T | null>;
  refresh(): Promise<void>;
  say(text: string, yours?: readonly string[]): void;
}

function makeUi(env: StepPanelEnv): Ui {
  const e = elements(env.document);
  const ui: Ui = {
    e,
    env,
    state: { kind: 'none' },
    onTab: async (run) => {
      const tabId = await env.activeTabId();
      return tabId === null ? null : run(tabId);
    },
    refresh: async () => {
      const raw = await ui
        .onTab((tabId) => env.send({ type: 'step.state', tabId }))
        .catch(() => null);
      ui.state = stepStateOf(raw);
      show(e, ui.state);
    },
    say: (text, yours = []) => {
      e.text.textContent = text;
      e.yours.replaceChildren(
        ...yours.map((line) => {
          const li = env.document.createElement('li');
          li.textContent = line;
          return li;
        }),
      );
    },
  };
  return ui;
}

const once = (ui: Ui, button: HTMLButtonElement, run: () => Promise<void>) => {
  button.addEventListener('click', () => {
    if (button.disabled) return;
    button.disabled = true;
    void run()
      .catch(() => {
        ui.say(STEP_TEXT.failed);
      })
      .finally(() => {
        button.disabled = false;
      });
  });
};

/** "Fill this step" and "I understand, fill this step". */
function bindPress(ui: Ui): void {
  const pressWith = (type: 'step.press' | 'step.notice') => async () => {
    const raw = await ui.onTab((tabId) => ui.env.send({ type, tabId })).catch(() => null);
    const v = pressViewOf(raw);
    await ui.refresh();
    ui.say(v.status, v.yours);
    ui.e.notice.hidden = !v.notice;
  };
  once(ui, ui.e.fill, pressWith('step.press'));
  once(ui, ui.e.agree, pressWith('step.notice'));
}

/** "Allow on this site": the browser's question starts in the click, nothing is awaited before it. */
function bindAllow(ui: Ui): void {
  ui.e.allow.addEventListener('click', () => {
    if (ui.state.kind !== 'ask') return;
    const asked = ui.env.requestPermission(ui.state.origins);
    void asked
      .catch(() => false)
      .then(async (granted) => {
        await ui.onTab((tabId) => ui.env.send({ type: 'step.permission', tabId, granted }));
        await ui.refresh();
        if (!granted) ui.say(STEP_TEXT.allowRefused);
      });
  });
}

/** Stop, and the three answers to "Did you send it?". Only "Yes" reaches the server. */
function bindAfter(ui: Ui): void {
  once(ui, ui.e.stop, async () => {
    await ui.onTab((tabId) => ui.env.send({ type: 'step.stop', tabId }));
    await ui.refresh();
    ui.say(STEP_TEXT.stopped);
  });
  once(ui, ui.e.yes, async () => {
    const r = (await ui.onTab((tabId) => ui.env.send({ type: 'step.reportSent', tabId }))) as {
      ok?: boolean;
      reason?: string;
    } | null;
    await ui.refresh();
    ui.say(r?.ok === true ? STEP_TEXT.reported : refusalText(r?.reason ?? 'failed'));
  });
  for (const [button, text] of [
    [ui.e.notYet, STEP_TEXT.notYetSent],
    [ui.e.unsure, STEP_TEXT.unsure],
  ] as const)
    button.addEventListener('click', () => {
      ui.e.asked.hidden = true;
      ui.say(text);
    });
}

export function startStepPanel(env: StepPanelEnv): { refresh(): Promise<void> } {
  const ui = makeUi(env);
  bindAllow(ui);
  bindPress(ui);
  bindAfter(ui);
  void ui.refresh();
  return { refresh: () => ui.refresh() };
}
