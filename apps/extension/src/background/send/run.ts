/**
 * Sending from the person's own browser (T-957 part 2, docs/design/T-957.md sections 2 and 3). Once
 * a minute the worker asks the server for the oldest application that waits for this browser, opens
 * it in a tab of its own, lets the content script fill it, and hands over to `redeem.ts`. Every rule
 * is the server's; this file only does one thing at a time and never does it twice.
 *
 * - One attempt at a time: `running` in this worker, the journal across workers.
 * - The tab is opened here, never focused, in a group named Autopilot, and closed at the end. A tab
 *   the person opened is never used (D10).
 * - The page is hostile input: its messages are matched to the tab, its answers are parsed.
 */
import {
  ApiError,
  extensionSendNext,
  extensionSendResult,
  type ExtensionSendOutcome,
} from '@autopilot/contracts';
import type { BuildTarget } from '../../hosts.js';
import type { AuthedApi } from '../api.js';
import type { StorageArea } from '../chrome.js';
import { createJournal, type Journal, type JournalEntry } from './journal.js';
import {
  answerOwnTab,
  filledWhole,
  hold,
  loaded,
  type ContentInput,
  type Held,
} from './own-tab.js';
import { OUTCOME_OF, PageStateReply, redeemAndPress } from './redeem.js';

export interface SendDeps {
  readonly api: AuthedApi;
  readonly isPaired: () => Promise<boolean>;
  readonly session: StorageArea;
  readonly target: BuildTarget;
  /** The browser has a normal window to open a tab in. */
  readonly hasWindow: () => Promise<boolean>;
  /** Opens a tab in the background, in the Autopilot group; its id. */
  readonly openTab: (url: string) => Promise<number>;
  readonly closeTab: (tabId: number) => Promise<void>;
  /** To the tab's top frame. */
  readonly sendToTab: (tabId: number, msg: object) => Promise<unknown>;
  /** Keeps the worker awake while an attempt runs; returns the way to stop. */
  readonly stayAwake: () => () => void;
  readonly wait?: (ms: number) => Promise<void>;
}

const LOAD_MS = 45_000;
const FILL_MS = 3 * 60_000;
/** Longer than the page's own 30 seconds of watching. */
const ANSWER_MS = 45_000;

interface Ctx extends SendDeps {
  readonly journal: Journal;
  readonly wait: (ms: number) => Promise<void>;
}

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const within = <T>(ctx: Ctx, ms: number, what: Promise<T>): Promise<T> =>
  Promise.race([
    what,
    ctx.wait(ms).then(() => {
      throw new Error('timed out');
    }),
  ]);

const ask = (ctx: Ctx, tabId: number, msg: object, ms = ANSWER_MS) =>
  within(ctx, ms, ctx.sendToTab(tabId, msg));

/** Fills the opened tab and takes it to the press. A throw means nothing was pressed. */
async function work(ctx: Ctx, h: Held, tabId: number, entry: JournalEntry) {
  const step = (stage: JournalEntry['stage']) => ctx.journal.write({ ...entry, tabId, stage });
  await step('filling');
  await within(ctx, LOAD_MS, loaded(h, 0));
  await ask(ctx, tabId, { type: 'fill.start' }, FILL_MS);
  let seen = h.loads;
  return redeemAndPress({
    api: ctx.api,
    target: ctx.target,
    token: entry.token,
    fillFailed: !filledWhole(h),
    askPage: (msg) => ask(ctx, tabId, msg),
    beforeRedeem: () => step('redeeming'),
    beforePress: () => {
      seen = h.loads;
      return step('pressing');
    },
    nextPage: async () => {
      await within(ctx, LOAD_MS, loaded(h, seen));
      return ask(ctx, tabId, { type: 'send.state' });
    },
  });
}

/** Tells the server once. A 4xx means it has its answer already; no answer is tried again later. */
async function report(ctx: Ctx, entry: JournalEntry, outcome: ExtensionSendOutcome) {
  await ctx.journal.write({ ...entry, stage: 'reporting', outcome });
  try {
    await ctx.api.call(extensionSendResult, { body: { token: entry.token, outcome } });
  } catch (err) {
    if (!(err instanceof ApiError) || err.status >= 500 || err.status === 429) return;
  }
  await ctx.journal.clear();
}

async function finish(ctx: Ctx, entry: JournalEntry, outcome: ExtensionSendOutcome | 'settled') {
  if (outcome === 'settled') await ctx.journal.clear();
  else await report(ctx, entry, outcome);
  if (entry.tabId !== undefined) await ctx.closeTab(entry.tabId).catch(() => undefined);
}

/** An attempt whose worker was stopped, or whose report did not arrive. Nothing here presses (D7). */
async function recover(ctx: Ctx, entry: JournalEntry): Promise<void> {
  if (entry.stage !== 'pressing') return finish(ctx, entry, entry.outcome ?? 'not_clicked');
  const shown = PageStateReply.safeParse(
    entry.tabId === undefined
      ? null
      : await ask(ctx, entry.tabId, { type: 'send.state' }).catch(() => null),
  );
  return finish(ctx, entry, shown.success ? OUTCOME_OF[shown.data.state] : 'unclear');
}

export function createSendController(deps: SendDeps) {
  const ctx: Ctx = { ...deps, journal: createJournal(deps.session), wait: deps.wait ?? pause };
  let running = false;
  let held: Held | null = null;
  /** The tab id is not known yet while the tab opens; its first page waits for it here. */
  let opening: Promise<unknown> = Promise.resolve();

  const open = async (h: Held): Promise<number> => {
    const tab = ctx.openTab(h.bundle.applyUrl);
    opening = tab.catch(() => undefined);
    return (h.tabId = await tab);
  };

  const start = async (): Promise<void> => {
    if (!(await ctx.isPaired()) || !(await ctx.hasWindow())) return;
    const answer = extensionSendNext.response.parse(await ctx.api.call(extensionSendNext));
    if (!('attempt' in answer)) return;
    const entry: JournalEntry = { token: answer.attempt.token, stage: 'filling' };
    await ctx.journal.write(entry);
    const h = (held = hold(answer.attempt, ctx.target));
    let outcome: ExtensionSendOutcome | 'settled' = 'not_clicked';
    if (h !== null)
      outcome = await open(h)
        .then((tabId) => work(ctx, h, tabId, entry))
        // Always before the press: `redeemAndPress` answers for everything after it.
        .catch(() => 'not_clicked' as const);
    const tabId = h?.tabId;
    await finish(ctx, tabId === undefined ? entry : { ...entry, tabId }, outcome);
  };

  return {
    /** The alarm, once a minute. */
    async tick(): Promise<void> {
      if (running) return;
      running = true;
      const sleep = ctx.stayAwake();
      try {
        const left = await ctx.journal.read();
        await (left === null ? start() : recover(ctx, left));
      } catch {
        // Not paired, outdated or offline: the next minute asks again.
      } finally {
        held = null;
        running = false;
        sleep();
      }
    },

    /** An application is in this worker's tab now. */
    busy: (): boolean => held !== null,

    /** A message from a content script: an answer if it comes from this worker's own tab. */
    async onContent(input: ContentInput): Promise<{ readonly reply: unknown } | null> {
      if (!running) return null;
      await opening;
      return held !== null && held.tabId === input.tabId
        ? { reply: answerOwnTab(held, input) }
        : null;
    },
  };
}

export type SendController = ReturnType<typeof createSendController>;
