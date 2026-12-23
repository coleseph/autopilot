/**
 * Extension token store (T-408 §4, S2, TM-EXT-03).
 *
 * Tokens live only in `chrome.storage.session`, pinned to TRUSTED_CONTEXTS so content scripts
 * cannot read them, and are gone when the browser restarts. The access token is refreshed ahead
 * of expiry with a single-flight lock, so concurrent callers share one refresh (T-103 rotates the
 * refresh token and treats reuse as theft). A rejected refresh clears the tokens: the user pairs
 * again.
 */
import { z } from 'zod';
import type { SessionStorageArea } from './chrome.js';

export const TOKENS_KEY = 'auth.tokens';
/** Refresh when less than this much lifetime is left. */
export const REFRESH_SKEW_MS = 60_000;

const Stored = z.strictObject({
  accessToken: z.string().min(1).max(4096),
  refreshToken: z.string().min(32).max(256),
  expiresAt: z.number().int().positive(),
});
type Stored = z.infer<typeof Stored>;

export interface TokenPair {
  readonly accessToken: string;
  readonly refreshToken: string;
  /** Seconds. */
  readonly expiresIn: number;
}

export class NotPairedError extends Error {
  constructor() {
    super('extension is not paired');
    this.name = 'NotPairedError';
  }
}

/** Thrown by `refresh` when the server refuses the refresh token (401/403); anything else is transient. */
export class RefreshRejectedError extends Error {
  constructor() {
    super('refresh token rejected');
    this.name = 'RefreshRejectedError';
  }
}

export interface TokenStoreDeps {
  readonly session: SessionStorageArea;
  readonly refresh: (refreshToken: string) => Promise<TokenPair>;
  readonly now?: () => number;
  /** Called when the server ended the pairing (refresh refused), after the tokens are cleared. */
  readonly onRevoked?: () => Promise<void>;
}

export interface TokenStore {
  /** Pins the session area to trusted contexts. Call once at startup. */
  init(): Promise<void>;
  save(pair: TokenPair): Promise<void>;
  clear(): Promise<void>;
  /** The server ended this pairing: clear the tokens and let the panel say so (T-726). */
  revoke(): Promise<void>;
  isPaired(): Promise<boolean>;
  /** A valid access token, refreshing first if it is near expiry. */
  accessToken(opts?: { forceRefresh?: boolean }): Promise<string>;
}

export function createTokenStore(deps: TokenStoreDeps): TokenStore {
  const now = deps.now ?? Date.now;
  let inflight: Promise<string> | null = null;

  const read = async (): Promise<Stored | null> => {
    const got = await deps.session.get(TOKENS_KEY);
    const parsed = Stored.safeParse(got[TOKENS_KEY]);
    return parsed.success ? parsed.data : null;
  };

  const save = async (pair: TokenPair): Promise<void> => {
    const stored = Stored.parse({
      accessToken: pair.accessToken,
      refreshToken: pair.refreshToken,
      expiresAt: now() + pair.expiresIn * 1000,
    });
    await deps.session.set({ [TOKENS_KEY]: stored });
  };

  const clear = () => deps.session.remove(TOKENS_KEY);
  const revoke = async (): Promise<void> => {
    await clear();
    await deps.onRevoked?.().catch(() => undefined);
  };

  const refresh = async (current: Stored): Promise<string> => {
    let pair: TokenPair;
    try {
      pair = await deps.refresh(current.refreshToken);
    } catch (err) {
      if (err instanceof RefreshRejectedError) {
        await revoke();
        throw new NotPairedError();
      }
      throw err;
    }
    try {
      await save(pair);
    } catch {
      // The server already rotated: the stored refresh token is spent, and presenting it again
      // would trip reuse detection. Drop it and report unpaired instead.
      await clear().catch(() => undefined);
      throw new NotPairedError();
    }
    return pair.accessToken;
  };

  // Concurrent callers that all find the token near expiry share one refresh.
  const joinOrStartRefresh = (current: Stored): Promise<string> => {
    inflight ??= refresh(current).finally(() => {
      inflight = null;
    });
    return inflight;
  };

  return {
    init: () => deps.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
    save,
    clear,
    revoke,
    isPaired: async () => (await read()) !== null,
    async accessToken(opts) {
      if (inflight) return inflight;
      const current = await read();
      if (current === null) throw new NotPairedError();
      if (opts?.forceRefresh !== true && current.expiresAt - now() > REFRESH_SKEW_MS) {
        return current.accessToken;
      }
      return joinOrStartRefresh(current);
    },
  };
}
