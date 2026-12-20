import { authMe, EXTENSION_VERSION_HEADER } from '@autopilot/contracts';
import { ExtensionOutdatedError } from './api.js';
import { describe, expect, it, vi } from 'vitest';
import { startBackground } from './index.js';
import {
  EXT_ID,
  EXT_VERSION,
  contentSender,
  errorBody,
  fakeChrome,
  jsonResponse,
  panelSender,
  testCrypto,
  urlOf,
} from './test-helpers.js';
import { NotPairedError, TOKENS_KEY } from './tokens.js';

const config = {
  target: 'test' as const,
  apiOrigin: 'https://api.autopilot.example',
  appOrigin: 'https://app.autopilot.example',
  filesOrigin: 'https://files.autopilot.example',
};
const tokens = (n: number) => ({
  accessToken: `a${n}`,
  refreshToken: `${'r'.repeat(40)}${n}`,
  expiresIn: 900,
});
const me = { userId: '00000000-0000-4000-8000-000000000001' };

describe('background wiring (T-408 part 1)', () => {
  it('registers only runtime.onMessage and pins session storage', async () => {
    const { chrome, listeners, session } = fakeChrome();
    startBackground(chrome, config, { fetch: vi.fn(), crypto: testCrypto });
    expect(listeners).toHaveLength(1);
    await vi.waitFor(() => {
      expect(session.levels).toEqual(['TRUSTED_CONTEXTS']);
    });
  });

  it('rejects foreign senders without saying why', async () => {
    const { chrome } = fakeChrome();
    const bg = startBackground(chrome, config, { fetch: vi.fn(), crypto: testCrypto });
    expect(await bg.handle({ type: 'panel.state' }, panelSender({ id: 'x' }))).toEqual({
      error: 'rejected',
    });
  });

  it('pairs from the panel and reports paired state; disconnect clears tokens', async () => {
    const { chrome, session } = fakeChrome(({ url }) => {
      const u = new URL(url);
      return Promise.resolve(
        `${u.searchParams.get('redirect_uri')}?code=${'c'.repeat(32)}&state=${u.searchParams.get('state')}`,
      );
    });
    const fetch = vi.fn((url: string | URL | Request) => {
      expect(urlOf(url)).toBe('https://api.autopilot.example/v1/auth/extension/token');
      return Promise.resolve(jsonResponse(200, tokens(1)));
    });
    const bg = startBackground(chrome, config, {
      fetch,
      crypto: testCrypto,
    });
    expect(await bg.handle({ type: 'panel.state' }, panelSender())).toEqual({
      paired: false,
      prefs: { autoFillOnOpen: false },
    });
    expect(await bg.handle({ type: 'pair.start' }, panelSender())).toEqual({ ok: true });
    expect(await bg.handle({ type: 'panel.state' }, panelSender())).toMatchObject({ paired: true });
    expect(await bg.handle({ type: 'pair.disconnect' }, panelSender())).toEqual({ paired: false });
    expect(session.data.has(TOKENS_KEY)).toBe(false);
  });

  it('a plan request while unpaired answers not_paired and calls nothing', async () => {
    const { chrome } = fakeChrome();
    const fetch = vi.fn();
    const bg = startBackground(chrome, config, { fetch, crypto: testCrypto });
    expect(await bg.handle({ type: 'plan.request' }, contentSender())).toEqual({
      error: 'not_paired',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('authed calls send the bearer; a 401 refreshes once and retries', async () => {
    const { chrome } = fakeChrome();
    const seen: string[] = [];
    const fetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization ?? '';
      seen.push(`${urlOf(url).replace(config.apiOrigin, '')} ${auth}`);
      if (urlOf(url).endsWith('/refresh')) return Promise.resolve(jsonResponse(200, tokens(2)));
      return Promise.resolve(
        auth === 'Bearer a1'
          ? jsonResponse(401, errorBody('unauthenticated'))
          : jsonResponse(200, me),
      );
    });
    const bg = startBackground(
      chrome,
      { ...config, target: 'prod' },
      {
        fetch,
        crypto: testCrypto,
      },
    );
    await bg.tokens.save(tokens(1));
    expect(await bg.api.call(authMe)).toEqual(me);
    expect(seen).toEqual([
      '/v1/auth/me Bearer a1',
      '/v1/auth/extension/refresh ',
      '/v1/auth/me Bearer a2',
    ]);
  });

  it('a refused refresh leaves the extension unpaired', async () => {
    const { chrome, session } = fakeChrome();
    const fetch = vi.fn(() => Promise.resolve(jsonResponse(401, errorBody('unauthenticated'))));
    const bg = startBackground(
      chrome,
      { ...config, target: 'prod' },
      {
        fetch,
        crypto: testCrypto,
      },
    );
    await bg.tokens.save(tokens(1));
    await expect(bg.api.call(authMe)).rejects.toBeInstanceOf(NotPairedError);
    expect(session.data.has(TOKENS_KEY)).toBe(false);
  });

  it('every call sends the build version; a 426 is outdated and keeps the pairing (CO-8)', async () => {
    const { chrome, session } = fakeChrome();
    const versions: (string | undefined)[] = [];
    const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      versions.push(
        (init?.headers as Record<string, string> | undefined)?.[EXTENSION_VERSION_HEADER],
      );
      return Promise.resolve(jsonResponse(426, errorBody('upgrade_required')));
    });
    const bg = startBackground(
      chrome,
      { ...config, target: 'prod' },
      { fetch, crypto: testCrypto },
    );
    await bg.tokens.save(tokens(1));
    await expect(bg.api.call(authMe)).rejects.toBeInstanceOf(ExtensionOutdatedError);
    expect(versions).toEqual([EXT_VERSION]);
    expect(session.data.has(TOKENS_KEY)).toBe(true);
  });

  it('the listener answers asynchronously', async () => {
    const { chrome, listeners } = fakeChrome();
    startBackground(chrome, config, { fetch: vi.fn(), crypto: testCrypto });
    const respond = vi.fn();
    expect(listeners[0]?.({ type: 'panel.state' }, panelSender(), respond)).toBe(true);
    await vi.waitFor(() => {
      expect(respond).toHaveBeenCalledWith({ paired: false, prefs: { autoFillOnOpen: false } });
    });
    expect(EXT_ID).toHaveLength(32);
  });
});
