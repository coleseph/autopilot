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
      pairing: { state: 'never_paired' },
    });
    expect(await bg.handle({ type: 'pair.start' }, panelSender())).toEqual({ ok: true });
    expect(await bg.handle({ type: 'panel.state' }, panelSender())).toMatchObject({ paired: true });
    expect(await bg.handle({ type: 'pair.disconnect' }, panelSender())).toEqual({ paired: false });
    expect(session.data.has(TOKENS_KEY)).toBe(false);
  });

  it('the panel can ask for the sending status and stop it, and an unpaired one gets not_paired and no call (T-955 part 3b)', async () => {
    const { chrome } = fakeChrome();
    const fetch = vi.fn();
    const bg = startBackground(chrome, config, { fetch, crypto: testCrypto });
    expect(await bg.handle({ type: 'panel.sending' }, panelSender())).toEqual({
      error: 'not_paired',
    });
    expect(await bg.handle({ type: 'panel.stopSending' }, panelSender())).toMatchObject({
      stopped: false,
    });
    expect(fetch).not.toHaveBeenCalled();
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

  it('a 426 is remembered for the panel until a call succeeds (CO-8)', async () => {
    const { chrome } = fakeChrome();
    let status = 426;
    const fetch = vi.fn(() =>
      Promise.resolve(
        status === 426 ? jsonResponse(426, errorBody('upgrade_required')) : jsonResponse(200, me),
      ),
    );
    const bg = startBackground(
      chrome,
      { ...config, target: 'prod' },
      { fetch, crypto: testCrypto },
    );
    await bg.tokens.save(tokens(1));
    const state = () => bg.handle({ type: 'panel.state' }, panelSender());
    expect(await state()).not.toHaveProperty('outdated');
    await expect(bg.api.call(authMe)).rejects.toBeInstanceOf(ExtensionOutdatedError);
    expect(await state()).toMatchObject({ paired: true, outdated: true });
    status = 200;
    await bg.api.call(authMe);
    expect(await state()).not.toHaveProperty('outdated');
  });

  it('the listener answers asynchronously', async () => {
    const { chrome, listeners } = fakeChrome();
    startBackground(chrome, config, { fetch: vi.fn(), crypto: testCrypto });
    const respond = vi.fn();
    expect(listeners[0]?.({ type: 'panel.state' }, panelSender(), respond)).toBe(true);
    await vi.waitFor(() => {
      expect(respond).toHaveBeenCalledWith({
        paired: false,
        prefs: { autoFillOnOpen: false },
        pairing: { state: 'never_paired' },
      });
    });
    expect(EXT_ID).toHaveLength(32);
  });

  describe('pairing across browser restarts (T-726 §3, D-24)', () => {
    const pairUrls: URL[] = [];
    const exchanged: unknown[] = [];
    const launch = ({ url }: { url: string }) => {
      const u = new URL(url);
      pairUrls.push(u);
      return Promise.resolve(
        `${u.searchParams.get('redirect_uri')}?code=${'c'.repeat(32)}&state=${u.searchParams.get('state')}`,
      );
    };
    const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      exchanged.push(JSON.parse(typeof init?.body === 'string' ? init.body : 'null'));
      return Promise.resolve(jsonResponse(200, tokens(1)));
    });
    const state = async (bg: ReturnType<typeof startBackground>) =>
      ((await bg.handle({ type: 'panel.state' }, panelSender())) as { pairing: { state: string } })
        .pairing.state;

    it('a restart empties storage.session only: the panel says the session ended, one click reconnects with the same install id', async () => {
      pairUrls.length = 0;
      exchanged.length = 0;
      const first = fakeChrome(launch);
      const bg1 = startBackground(first.chrome, config, { fetch, crypto: testCrypto });
      expect(await state(bg1)).toBe('never_paired');
      await bg1.handle({ type: 'pair.start' }, panelSender());
      expect(pairUrls[0]?.searchParams.has('prompt')).toBe(false);
      expect(await state(bg1)).toBe('paired');

      // Restart: a new worker, the same storage.local, an empty storage.session.
      const second = fakeChrome(launch);
      for (const [k, v] of first.local.data) second.local.data.set(k, v);
      const bg2 = startBackground(second.chrome, config, { fetch, crypto: testCrypto });
      expect(await state(bg2)).toBe('session_ended');
      expect(await bg2.tokens.isPaired()).toBe(false);
      await bg2.handle({ type: 'pair.start' }, panelSender());
      expect(pairUrls[1]?.searchParams.get('prompt')).toBe('reconnect');
      expect(await state(bg2)).toBe('paired');

      const ids = exchanged.map((b) => (b as { installationId: string }).installationId);
      expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
      expect(ids[1]).toBe(ids[0]);
      // storage.local never holds a token, code, verifier or plan value.
      const allowed = new Set<string>([
        'deviceLabel',
        'installationId',
        'lastUnpairReason',
        'pairedBefore',
      ]);
      for (const k of second.local.data.keys()) expect(allowed.has(k), k).toBe(true);
      const dump = JSON.stringify([...second.local.data]);
      expect(dump).not.toContain('r'.repeat(40));
      expect(dump).not.toContain('c'.repeat(32));
    });

    it('a refused refresh shows revoked; Disconnect shows the plain connect state', async () => {
      const refused = vi.fn(() => Promise.resolve(jsonResponse(401, errorBody('unauthenticated'))));
      const a = fakeChrome(launch);
      const bgA = startBackground(a.chrome, config, { fetch: refused, crypto: testCrypto });
      await bgA.tokens.save(tokens(1));
      await bgA.tokens.accessToken({ forceRefresh: true }).catch(() => undefined);
      expect(await state(bgA)).toBe('revoked');
      await bgA.handle({ type: 'pair.start' }, panelSender()).catch(() => undefined);

      const b = fakeChrome(launch);
      const bgB = startBackground(b.chrome, config, { fetch, crypto: testCrypto });
      await bgB.handle({ type: 'pair.start' }, panelSender());
      await bgB.handle({ type: 'pair.disconnect' }, panelSender());
      expect(await state(bgB)).toBe('never_paired');
      await bgB.handle({ type: 'pair.start' }, panelSender());
      expect(await state(bgB)).toBe('paired');
    });
  });
});
