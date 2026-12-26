/**
 * Side panel page (T-408 §4), built to panel.js and loaded by sidepanel.html. It only sends
 * `PanelMessage`s to its own background and shows fixed strings from `view.ts` with
 * `textContent`; it never renders page or API text as HTML and never talks to a page itself.
 * The active tab id comes from `tabs.query`, which needs no `tabs` permission for the id.
 */
import { PanelNotice, type PanelMessage } from '../messages.js';
import {
  MESSAGES,
  choicesOfFill,
  readyOf,
  sendingOf,
  statusOfFill,
  statusOfOpen,
  statusOfPair,
  statusOfReview,
  statusOfSave,
  statusOfStop,
  viewOfState,
} from './view.js';

export interface PanelEnv {
  readonly document: Document;
  send(msg: PanelMessage): Promise<unknown>;
  activeTabId(): Promise<number | null>;
  /** Messages from the extension's own background (main.ts checks the sender). */
  onBackground(cb: (msg: unknown) => void): void;
}

export function startPanel(env: PanelEnv): { refresh(): Promise<void> } {
  const doc = env.document;
  const el = (id: string): HTMLElement => {
    const e = doc.getElementById(id);
    if (e === null) throw new Error(`panel element #${id} missing`);
    return e;
  };
  const button = (id: string) => el(id) as HTMLButtonElement;
  const status = el('status');
  const connect = button('connect');
  const disconnect = button('disconnect');
  const fill = button('fill');
  const save = button('save');
  const auto = el('auto-fill') as HTMLInputElement;
  const autoRow = el('auto-fill-row');
  const say = (s: string) => {
    status.textContent = s;
  };
  const review = button('review');
  /** The tab whose plan waits for approval; "Review on the web" opens its review page. */
  let reviewTab: number | null = null;
  const sendingSection = el('sending');
  const sendingStatus = el('sending-status');
  const stop = button('stop-sending');
  const readySection = el('ready');
  const readyList = el('ready-list');

  /**
   * The ready list (T-732 §5), shown first. Loaded on open and after each action, never polled.
   * Each row sends only its application id; the background finds and checks the URL itself.
   */
  const loadReady = async (usable: boolean) => {
    const lines = usable
      ? readyOf(await env.send({ type: 'panel.ready' }).catch(() => undefined))
      : [];
    readyList.replaceChildren(
      ...lines.map((line) => {
        const li = doc.createElement('li');
        const name = doc.createElement('span');
        name.textContent = line.label;
        li.append(name, ' ');
        if (line.openable) {
          const open = doc.createElement('button');
          open.type = 'button';
          open.textContent = 'Open job';
          open.addEventListener('click', () => {
            open.disabled = true;
            void env
              .send({ type: 'panel.openReady', applicationId: line.applicationId })
              .then((r) => {
                say(statusOfOpen(r));
              })
              .catch(() => {
                say(MESSAGES.openFailed);
              })
              .finally(() => {
                open.disabled = false;
              });
          });
          li.append(open);
        } else {
          const note = doc.createElement('span');
          note.textContent = MESSAGES.openFromWeb;
          li.append(note);
        }
        return li;
      }),
    );
    readySection.hidden = lines.length === 0;
  };

  /**
   * The send approval line (T-955 part 3): whether sending is automatic, and the one Stop button
   * while it is. Read on open and after each action, never polled. The panel can only stop it.
   */
  const loadSending = async (usable: boolean) => {
    sendingSection.hidden = !usable;
    if (!usable) return;
    const s = sendingOf(await env.send({ type: 'panel.sending' }).catch(() => undefined));
    sendingStatus.textContent = s.text;
    stop.hidden = !s.canStop;
    stop.disabled = false;
  };

  const refresh = async () => {
    const v = viewOfState(await env.send({ type: 'panel.state' }).catch(() => undefined));
    // An outdated build can neither connect nor fill: only the update message and Disconnect remain.
    const usable = v.paired && v.outdated !== true;
    connect.hidden = v.paired || v.outdated === true;
    connect.textContent = v.connectLabel;
    disconnect.hidden = !v.paired;
    // Not paired: the actions are not shown at all, so the connect card is the only thing to do.
    for (const e of [fill, save, autoRow]) e.hidden = !usable;
    fill.disabled = !usable;
    save.disabled = !usable;
    auto.disabled = !usable;
    auto.checked = v.autoFillOnOpen;
    say(reviewTab === null ? v.status : MESSAGES.reviewFirst);
    await loadReady(usable);
    await loadSending(usable);
  };

  /** Runs one action at a time; its own button stays disabled while it runs. */
  const action = (button: HTMLButtonElement, run: () => Promise<string | null>) => {
    button.addEventListener('click', () => {
      if (button.disabled) return;
      button.disabled = true;
      void run()
        .catch(() => MESSAGES.failed)
        .then(async (s) => {
          await refresh();
          if (s !== null) say(s);
          // A refusal heard while the action ran stays on screen.
          if (reviewTab !== null) say(MESSAGES.reviewFirst);
        });
    });
  };
  const onTab = async (type: 'panel.fill' | 'panel.saveJob', of: (r: unknown) => string) => {
    const tabId = await env.activeTabId();
    if (tabId === null) return MESSAGES.noTab;
    return of(await env.send({ type, tabId }));
  };

  /** One button per form when a tab has several; each fills exactly that frame (T-726 §2.3.6). */
  const forms = doc.createElement('div');
  forms.id = 'forms';
  status.after(forms);
  const fillTab = async (): Promise<string> => {
    const tabId = await env.activeTabId();
    if (tabId === null) return MESSAGES.noTab;
    forms.replaceChildren();
    review.hidden = true;
    reviewTab = null;
    const reply = await env.send({ type: 'panel.fill', tabId });
    for (const c of choicesOfFill(reply)) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = c.label;
      b.addEventListener('click', () => {
        forms.replaceChildren();
        void env
          .send({ type: 'panel.fill', tabId, frameId: c.frameId })
          .then((r) => {
            say(statusOfFill(r));
          })
          .catch(() => {
            say(MESSAGES.failed);
          });
      });
      forms.append(b);
    }
    return statusOfFill(reply);
  };

  /**
   * T-708 §11: a plan refused as unapproved. Only for the tab in front; the panel gets an enum and
   * the tab id, and the background opens the review page from its own record.
   */
  env.onBackground((raw) => {
    const n = PanelNotice.safeParse(raw);
    if (!n.success) return;
    void env.activeTabId().then((tabId) => {
      if (tabId !== n.data.tabId) return;
      reviewTab = tabId;
      review.hidden = false;
      say(MESSAGES.reviewFirst);
    });
  });
  review.addEventListener('click', () => {
    if (reviewTab === null || review.disabled) return;
    review.disabled = true;
    void env
      .send({ type: 'panel.openReview', tabId: reviewTab })
      .then(statusOfReview, () => MESSAGES.reviewFailed)
      .then((s) => {
        say(s);
      })
      .finally(() => {
        review.disabled = false;
      });
  });

  action(connect, async () => statusOfPair(await env.send({ type: 'pair.start' })));
  action(disconnect, async () => {
    await env.send({ type: 'pair.disconnect' });
    return MESSAGES.disconnected;
  });
  action(stop, async () =>
    statusOfStop(await env.send({ type: 'panel.stopSending' }).catch(() => undefined)),
  );
  action(fill, fillTab);
  action(save, () => onTab('panel.saveJob', statusOfSave));
  auto.addEventListener('change', () => {
    void env
      .send({ type: 'panel.setPrefs', autoFillOnOpen: auto.checked })
      .catch(() => undefined)
      .then(refresh);
  });

  say(MESSAGES.loading);
  void refresh();
  return { refresh };
}
