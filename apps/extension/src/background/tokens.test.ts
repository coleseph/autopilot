import { describe, expect, it, vi } from 'vitest';
import { fakeSession } from './test-helpers.js';
import {
  NotPairedError,
  RefreshRejectedError,
  TOKENS_KEY,
  createTokenStore,
  type TokenPair,
} from './tokens.js';

const RT = 'r'.repeat(40);
const pair = (n: number, expiresIn = 900): TokenPair => ({
  accessToken: `access-${n}`,
  refreshToken: `${RT}${n}`,
  expiresIn,
});

function setup(refresh: (rt: string) => Promise<TokenPair>) {
  let t = 1_000_000;
  const session = fakeSession();
  const store = createTokenStore({ session, refresh, now: () => t });
  return { store, session, advance: (ms: number) => (t += ms) };
}

describe('extension token store (T-408 §4)', () => {
  it('pins storage.session to trusted contexts and never raises it', async () => {
    const { store, session } = setup(() => Promise.reject(new Error('unused')));
    await store.init();
    expect(session.levels).toEqual(['TRUSTED_CONTEXTS']);
  });

  it('keeps tokens only in storage.session', async () => {
    const { store, session } = setup(() => Promise.reject(new Error('unused')));
    await store.save(pair(1));
    expect([...session.data.keys()]).toEqual([TOKENS_KEY]);
    expect(await store.accessToken()).toBe('access-1');
    expect(await store.isPaired()).toBe(true);
  });

  it('throws NotPaired when there are no tokens', async () => {
    const { store } = setup(() => Promise.reject(new Error('unused')));
    await expect(store.accessToken()).rejects.toBeInstanceOf(NotPairedError);
    expect(await store.isPaired()).toBe(false);
  });

  it('refreshes ahead of expiry, single-flight across concurrent callers', async () => {
    let release: (p: TokenPair) => void = () => undefined;
    const refresh = vi.fn(
      () =>
        new Promise<TokenPair>((r) => {
          release = r;
        }),
    );
    const { store, advance } = setup(refresh);
    await store.save(pair(1));
    advance(900_000 - 30_000);
    const calls = [store.accessToken(), store.accessToken(), store.accessToken()];
    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalledTimes(1);
    });
    release(pair(2));
    expect(await Promise.all(calls)).toEqual(['access-2', 'access-2', 'access-2']);
    expect(refresh).toHaveBeenCalledWith(`${RT}1`);
    expect(await store.accessToken()).toBe('access-2');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('a rejected refresh (401) clears the tokens', async () => {
    const { store, session, advance } = setup(() => Promise.reject(new RefreshRejectedError()));
    await store.save(pair(1));
    advance(899_000);
    await expect(store.accessToken()).rejects.toBeInstanceOf(NotPairedError);
    expect(session.data.size).toBe(0);
  });

  it('a transient refresh failure keeps the tokens for a retry', async () => {
    const refresh = vi
      .fn<(rt: string) => Promise<TokenPair>>()
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(pair(2));
    const { store, advance } = setup(refresh);
    await store.save(pair(1));
    advance(899_000);
    await expect(store.accessToken()).rejects.toBeInstanceOf(TypeError);
    expect(await store.accessToken()).toBe('access-2');
  });

  it('forceRefresh refreshes a still-valid token', async () => {
    const { store } = setup(() => Promise.resolve(pair(9)));
    await store.save(pair(1));
    expect(await store.accessToken({ forceRefresh: true })).toBe('access-9');
  });

  it('ignores a malformed stored value', async () => {
    const { store, session } = setup(() => Promise.reject(new Error('unused')));
    await session.set({ [TOKENS_KEY]: { accessToken: 'x' } });
    expect(await store.isPaired()).toBe(false);
  });

  it('a failed save after a successful refresh reports unpaired, never reuses the old token', async () => {
    const refresh = vi.fn(() => Promise.resolve(pair(2)));
    const { store, session, advance } = setup(refresh);
    await store.save(pair(1));
    advance(899_000);
    const realSet = session.set.bind(session);
    session.set = () => Promise.reject(new Error('quota'));
    await expect(store.accessToken()).rejects.toBeInstanceOf(NotPairedError);
    expect(session.data.has(TOKENS_KEY)).toBe(false);
    session.set = realSet;
    await expect(store.accessToken()).rejects.toBeInstanceOf(NotPairedError);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
