/**
 * Background service worker wiring (T-408). The listeners are `runtime.onMessage`, guarded by
 * `acceptMessage`, and the send alarm (T-957); there is no `onMessageExternal` anywhere (S1). Fill,
 * outcome and save-job handling live in `fill.ts`, sending in `send/`.
 */
import type { BuildTarget } from '../hosts.js';
import { acceptMessage } from './accept.js';
import {
  createAuthedApi,
  exchangeCode,
  ExtensionOutdatedError,
  refreshTokens,
  type AuthedApi,
} from './api.js';
import type { ChromeApi } from './chrome.js';
import { createFillController, type FillController } from './fill.js';
import { startPairing } from './pairing.js';
import { createOutdatedFlag, trackOutdated } from './outdated.js';
import { createPairingMeta } from './pairing-state.js';
import { createReadyController, type ReadyController } from './ready.js';
import { createSendController, type SendController } from './send/run.js';
import { createSendingController, type SendingController } from './sending.js';
import { stepChromeOf, type StepChromeApi } from './step-fill/chrome.js';
import { createStepFill, type StepFillController } from './step-fill/controller.js';
import type { CryptoLike } from './pkce.js';
import { createTokenStore, type TokenStore } from './tokens.js';

export interface BackgroundConfig {
  readonly target: BuildTarget;
  readonly apiOrigin: string;
  readonly appOrigin: string;
  /** Origin of presigned resume downloads (T-408 §18). */
  readonly filesOrigin: string;
}

export interface Background {
  readonly tokens: TokenStore;
  readonly api: AuthedApi;
  readonly fill: FillController;
  readonly ready: ReadyController;
  readonly sending: SendingController;
  readonly send: SendController;
  /** Filling a step where the person sends (T-754); null in a build without a step script. */
  readonly step: StepFillController | null;
  handle(raw: unknown, sender: Parameters<typeof acceptMessage>[1]): Promise<unknown>;
}

const SEND_ALARM = 'send.tick';
/** A stopped worker costs an attempt, and Chrome stops one after 30 quiet seconds. */
const AWAKE_EVERY_MS = 20_000;

/** The tab a send runs in: in plain sight, never focused, never one the person opened (T-957 D10). */
function sendTabs(chrome: ChromeApi) {
  const lastWindow = () => chrome.windows.getLastFocused({ windowTypes: ['normal'] });
  return {
    hasWindow: () =>
      lastWindow().then(
        () => true,
        () => false,
      ),
    openTab: async (url: string) => {
      const { id: windowId } = await lastWindow();
      const tab = await chrome.tabs.create({
        url,
        active: false,
        ...(windowId === undefined ? {} : { windowId }),
      });
      if (tab.id === undefined) throw new Error('no tab');
      const { id } = tab;
      // The name is for the person. A send does not depend on it.
      await chrome.tabs
        .group({ tabIds: id })
        .then((group) => chrome.tabGroups.update(group, { title: 'Autopilot' }))
        .catch(() => undefined);
      return id;
    },
    closeTab: (tabId: number) => chrome.tabs.remove(tabId),
    sendToTab: (tabId: number, msg: object) => chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }),
    stayAwake: () => {
      const timer = setInterval(() => {
        void chrome.storage.session.get(SEND_ALARM);
      }, AWAKE_EVERY_MS);
      return () => {
        clearInterval(timer);
      };
    },
  };
}

/** Asks once a minute. The listener is registered at once, or a woken worker would miss its alarm. */
function everyMinute(chrome: ChromeApi, tick: () => Promise<void>): void {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === SEND_ALARM) void tick();
  });
  void chrome.alarms.get(SEND_ALARM).then(async (there) => {
    if (there === undefined) await chrome.alarms.create(SEND_ALARM, { periodInMinutes: 1 });
  });
}

export function startBackground(
  chrome: ChromeApi,
  config: BackgroundConfig,
  io: { readonly fetch: typeof fetch; readonly crypto: CryptoLike; readonly now?: () => number },
  // Only a build that ships a step script has `scripting` (T-754 part 4).
  stepChrome: StepChromeApi | null = stepChromeOf(chrome),
): Background {
  const apiDeps = {
    apiOrigin: config.apiOrigin,
    fetch: io.fetch,
    validateResponses: config.target !== 'prod',
    version: chrome.runtime.getManifest().version,
  };
  const meta = createPairingMeta(chrome.storage.local, io.crypto);
  const tokens = createTokenStore({
    session: chrome.storage.session,
    refresh: (rt) => refreshTokens(apiDeps, rt),
    onRevoked: () => meta.markUnpaired('revoked'),
  });
  const outdated = createOutdatedFlag(chrome.storage.session);
  const api = trackOutdated(createAuthedApi(apiDeps, tokens), outdated);
  const fill = createFillController({
    api,
    session: chrome.storage.session,
    local: chrome.storage.local,
    sendToTab: (tabId, msg, opts) => chrome.tabs.sendMessage(tabId, msg, opts),
    target: config.target,
    now: io.now ?? (() => Date.now()),
    fetch: io.fetch,
    filesOrigin: config.filesOrigin,
    appOrigin: config.appOrigin,
    openTab: async (url) => {
      await chrome.tabs.create({ url, active: true });
    },
    notifyPanel: async (msg) => {
      await chrome.runtime.sendMessage(msg);
    },
  });
  const ready = createReadyController({
    api,
    target: config.target,
    openTab: async (url) => {
      await chrome.tabs.create({ url, active: true });
    },
  });
  const send = createSendController({
    api,
    isPaired: () => tokens.isPaired(),
    session: chrome.storage.session,
    target: config.target,
    ...sendTabs(chrome),
  });
  const sending = createSendingController({ api, busy: () => send.busy() });
  const ctx = {
    extensionId: chrome.runtime.id,
    target: config.target,
    panelUrl: chrome.runtime.getURL('sidepanel.html'),
  };

  const step =
    stepChrome === null
      ? null
      : createStepFill({
          chrome: stepChrome,
          api,
          target: config.target,
          now: io.now ?? (() => Date.now()),
          appOrigin: config.appOrigin,
          openTab: async (url) => {
            await chrome.tabs.create({ url, active: true });
          },
        });

  const handle = async (raw: unknown, sender: Parameters<typeof acceptMessage>[1]) => {
    const stepReply = step === null ? null : await step.handle(raw, sender);
    if (stepReply !== null) return stepReply;
    const a = acceptMessage(ctx, sender, raw);
    if (!a.ok) return { error: 'rejected' };
    if (a.from === 'content') {
      const own = await send.onContent(a);
      return own === null ? fill.onContent(a) : own.reply;
    }
    switch (a.msg.type) {
      case 'panel.state': {
        const paired = await tokens.isPaired();
        const { state, deviceLabel } = await meta.state(paired);
        return {
          paired,
          prefs: await fill.prefs(),
          pairing: { state, ...(deviceLabel === null ? {} : { deviceLabel }) },
          ...((await outdated.isOutdated()) ? { outdated: true } : {}),
        };
      }
      case 'panel.setPrefs':
        await fill.setPrefs({ autoFillOnOpen: a.msg.autoFillOnOpen });
        return { prefs: await fill.prefs() };
      case 'pair.start':
        return startPairing({
          extensionId: chrome.runtime.id,
          appOrigin: config.appOrigin,
          crypto: io.crypto,
          session: chrome.storage.session,
          launchWebAuthFlow: (o) => chrome.identity.launchWebAuthFlow(o),
          exchange: (code, verifier, installationId) =>
            exchangeCode(apiDeps, code, verifier, installationId).catch(async (err: unknown) => {
              if (err instanceof ExtensionOutdatedError)
                await outdated.mark().catch(() => undefined);
              throw err;
            }),
          tokens,
          meta,
        });
      case 'pair.disconnect':
        await tokens.clear();
        await meta.markUnpaired('disconnected');
        return { paired: false };
      case 'panel.fill':
        return fill.fill(a.msg.tabId, a.msg.frameId);
      case 'panel.saveJob':
        return fill.saveJob(a.msg.tabId);
      case 'panel.ready':
        return ready.list();
      case 'panel.openReady':
        return ready.open(a.msg.applicationId);
      case 'panel.sending':
        return sending.status();
      case 'panel.stopSending':
        return sending.stop();
      case 'panel.openReview':
        return fill.openReview(a.msg.tabId);
    }
  };

  void tokens.init();
  everyMinute(chrome, () => send.tick());
  void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true });
  chrome.runtime.onMessage.addListener((raw, sender, respond) => {
    handle(raw, sender).then(respond, () => {
      respond({ error: 'failed' });
    });
    return true;
  });
  return { tokens, api, fill, ready, sending, send, step, handle };
}
