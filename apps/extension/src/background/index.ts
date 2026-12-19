/**
 * Background service worker wiring (T-408 part 1). The only listener is `runtime.onMessage`,
 * guarded by `acceptMessage`; there is no `onMessageExternal` anywhere (S1). Fill, save-job and
 * outcome handling arrive in parts 2 and 3; until then those messages get `not_available`.
 */
import type { BuildTarget } from '../hosts.js';
import { acceptMessage } from './accept.js';
import { createAuthedApi, exchangeCode, refreshTokens, type AuthedApi } from './api.js';
import type { ChromeApi } from './chrome.js';
import { startPairing } from './pairing.js';
import type { CryptoLike } from './pkce.js';
import { createTokenStore, type TokenStore } from './tokens.js';

export interface BackgroundConfig {
  readonly target: BuildTarget;
  readonly apiOrigin: string;
  readonly appOrigin: string;
}

export interface Background {
  readonly tokens: TokenStore;
  readonly api: AuthedApi;
  handle(raw: unknown, sender: Parameters<typeof acceptMessage>[1]): Promise<unknown>;
}

export function startBackground(
  chrome: ChromeApi,
  config: BackgroundConfig,
  io: { readonly fetch: typeof fetch; readonly crypto: CryptoLike },
): Background {
  const apiDeps = {
    apiOrigin: config.apiOrigin,
    fetch: io.fetch,
    validateResponses: config.target !== 'prod',
  };
  const tokens = createTokenStore({
    session: chrome.storage.session,
    refresh: (rt) => refreshTokens(apiDeps, rt),
  });
  const api = createAuthedApi(apiDeps, tokens);
  const ctx = {
    extensionId: chrome.runtime.id,
    target: config.target,
    panelUrl: chrome.runtime.getURL('sidepanel.html'),
  };

  const handle = async (raw: unknown, sender: Parameters<typeof acceptMessage>[1]) => {
    const a = acceptMessage(ctx, sender, raw);
    if (!a.ok) return { error: 'rejected' };
    if (a.from === 'content') return { error: 'not_available' };
    switch (a.msg.type) {
      case 'panel.state':
        return { paired: await tokens.isPaired() };
      case 'pair.start':
        return startPairing({
          extensionId: chrome.runtime.id,
          appOrigin: config.appOrigin,
          crypto: io.crypto,
          session: chrome.storage.session,
          launchWebAuthFlow: (o) => chrome.identity.launchWebAuthFlow(o),
          exchange: (code, verifier) => exchangeCode(apiDeps, code, verifier),
          tokens,
        });
      case 'pair.disconnect':
        await tokens.clear();
        return { paired: false };
      case 'panel.fill':
      case 'panel.saveJob':
        return { error: 'not_available' };
    }
  };

  void tokens.init();
  void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true });
  chrome.runtime.onMessage.addListener((raw, sender, respond) => {
    handle(raw, sender).then(respond, () => {
      respond({ error: 'failed' });
    });
    return true;
  });
  return { tokens, api, handle };
}
