/**
 * The token keeper (T-910 sections 5 and 8). The access token lives only in this closure; the
 * refresh token is read from the vault only inside a refresh or a sign-out. One refresh runs at a
 * time however many callers wait on it.
 *
 * Lost responses (section 5.2): before a refresh is sent, the vault records that one is in flight;
 * the new token is written before the marker is cleared. A failure with no HTTP status is retried
 * with the same token at once, then after 1 s and 2 s, inside the API's 10 s grace. Past that, the
 * API's late retry (part 1) accepts the same token with a fresh proof, so a later attempt is safe.
 */
import {
  ApiError,
  authMobileRefresh,
  callRoute,
  type ExtensionTokenPair,
} from '@autopilot/contracts';
import { fromBase64url } from './encoding';
import type { SessionConfig, SessionPorts, VaultState } from './ports';
import { refreshProof } from './proof';

/** Refresh this long before the access token's 15-minute expiry. */
export const EARLY_REFRESH_MS = 60_000;
/** Same-token retries after a failure with no HTTP status: all inside the API's 10 s grace. */
export const LOST_RESPONSE_RETRIES_MS = [0, 1000, 2000] as const;
/** Backoff after a transient refusal (429, 5xx, offline): 1, 2, 4 … 60 s, plus up to 20% jitter. */
export const BACKOFF_MAX_MS = 60_000;
/**
 * Each refresh attempt gives up after this. The last attempt then leaves at most
 * 2 × 2500 + 1000 + 2000 = 8000 ms after the first, which keeps 2 s of the API's 10 s grace for
 * network delay and clock drift between the phone and the API.
 */
export const ATTEMPT_TIMEOUT_MS = 2500;
/**
 * The latest the last same-token attempt may leave, after the first: 1 s inside the grace. It
 * bounds departure, not arrival: on a slow upload the last attempt can reach the API up to about
 * 10.5 s after the first left. A repeat that lands just past the grace is then a late retry (part
 * 1), which the API accepts with the fresh proof, so it is still never a reuse.
 */
export const LOST_RESPONSE_BUDGET_MS = 9000;

/** `definite`: the API refused the token for good (the session wipes). `transient`: try later. */
export type RefreshResult = 'ok' | 'definite' | 'transient';

interface Access {
  readonly token: string;
  readonly expiresAtMs: number;
}

export interface TokenKeeper {
  /** A bearer value fresh for at least EARLY_REFRESH_MS, refreshing first when needed. */
  bearer(): Promise<{ readonly token: string } | { readonly refused: RefreshResult }>;
  /** Single flight: concurrent callers share one request. */
  refresh(): Promise<RefreshResult>;
  /** The current token, to tell whether a 401 was for a token already replaced. */
  current(): string | null;
  /** After a pairing exchange: keep the access token in memory. */
  accept(pair: ExtensionTokenPair): void;
  /** Drops the access token; a refresh already in flight will not store what it gets. */
  forget(): void;
  /** Resolves once no refresh is in flight. */
  settle(): Promise<void>;
}

/** The pairing id (`pid`) from an access token's payload. The API verifies it; we only read it. */
export function pairingIdOf(accessToken: string): string | null {
  const part = accessToken.split('.')[1];
  const bytes = part === undefined ? null : fromBase64url(part);
  if (bytes === null) return null;
  try {
    const claims: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const pid =
      claims !== null && typeof claims === 'object' && 'pid' in claims ? claims.pid : undefined;
    return typeof pid === 'string' && pid !== '' ? pid : null;
  } catch {
    return null;
  }
}

interface KeeperState {
  access: Access | null;
  inFlight: Promise<RefreshResult> | null;
  failures: number;
  notBefore: number;
  /** Bumped by forget(), so a refresh already in flight stores nothing. */
  epoch: number;
}

type Deps = {
  readonly ports: SessionPorts;
  readonly config: SessionConfig;
  readonly k: KeeperState;
};

const keep = ({ ports, k }: Deps, pair: ExtensionTokenPair): void => {
  k.access = { token: pair.accessToken, expiresAtMs: ports.clock.now() + pair.expiresIn * 1000 };
};

const backOff = ({ ports, k }: Deps): void => {
  k.failures += 1;
  const base = Math.min(BACKOFF_MAX_MS, 1000 * 2 ** (k.failures - 1));
  const jitter = (ports.crypto.randomBytes(1)[0] ?? 0) / 255;
  k.notBefore = ports.clock.now() + base + Math.floor(base * 0.2 * jitter);
};

/**
 * The port's fetch with a deadline: past it the attempt fails with no HTTP status, like a lost
 * response (the abort rejects the fetch). The clock port decides when, so tests drive it.
 */
function withTimeout(ports: SessionPorts, ms: number): typeof fetch {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const abort = new AbortController();
    const cancel = ports.clock.timeout(ms, () => {
      abort.abort();
    });
    try {
      return await ports.fetch(input, { ...init, signal: abort.signal });
    } finally {
      cancel();
    }
  };
}

/** One attempt; null when the request got no HTTP answer (the response may have been lost). */
async function attempt(d: Deps, state: VaultState, at: number): Promise<RefreshResult | null> {
  const { ports, config } = d;
  let pair: ExtensionTokenPair;
  try {
    const dpop = await refreshProof(ports, config.apiOrigin, state.refreshToken);
    pair = await callRoute(
      authMobileRefresh,
      { body: { refreshToken: state.refreshToken } },
      {
        baseUrl: config.apiOrigin,
        fetch: withTimeout(ports, ATTEMPT_TIMEOUT_MS),
        getAuth: () => ({ dpop }),
        validateResponses: config.validateResponses ?? false,
      },
    );
  } catch (err) {
    if (!(err instanceof ApiError)) return null;
    // 401: an unknown, revoked, reused or expired family, a bad proof (proof_invalid), or a
    // deleted account. Anything else (429, 5xx, a 403 pending_deletion) keeps the session.
    return err.status === 401 ? 'definite' : 'transient';
  }
  // A wipe ran while this was in flight: store nothing.
  if (at !== d.k.epoch) return 'definite';
  // The new token is stored before the marker goes, so a crash here keeps one usable token. A
  // storage failure is not a lost response: it propagates rather than being retried.
  await ports.vault.write({
    refreshToken: pair.refreshToken,
    pairingId: pairingIdOf(pair.accessToken) ?? state.pairingId,
    installationId: state.installationId,
  });
  keep(d, pair);
  return 'ok';
}

async function runRefresh(d: Deps): Promise<RefreshResult> {
  const { ports, k } = d;
  const at = k.epoch;
  if (ports.clock.now() < k.notBefore) return 'transient';
  const state = await ports.vault.read();
  if (state === null) return 'definite';
  if (state.rotationStartedAt === undefined)
    await ports.vault.write({ ...state, rotationStartedAt: ports.clock.now() });
  for (const delay of LOST_RESPONSE_RETRIES_MS) {
    if (delay > 0) await ports.clock.sleep(delay);
    const result = await attempt(d, state, at);
    if (result === null) continue;
    ports.log?.('session.refresh', result);
    if (result === 'ok') k.failures = 0;
    else if (result === 'transient') backOff(d);
    return result;
  }
  ports.log?.('session.refresh', 'no_answer');
  backOff(d);
  return 'transient';
}

export function createTokenKeeper(ports: SessionPorts, config: SessionConfig): TokenKeeper {
  const k: KeeperState = { access: null, inFlight: null, failures: 0, notBefore: 0, epoch: 0 };
  const d: Deps = { ports, config, k };

  const refresh = (): Promise<RefreshResult> => {
    k.inFlight ??= runRefresh(d).finally(() => {
      k.inFlight = null;
    });
    return k.inFlight;
  };

  return {
    async bearer() {
      if (k.access === null || k.access.expiresAtMs - ports.clock.now() < EARLY_REFRESH_MS) {
        const result = await refresh();
        if (result !== 'ok') return { refused: result };
      }
      return k.access === null ? { refused: 'transient' } : { token: k.access.token };
    },
    refresh,
    current: () => k.access?.token ?? null,
    accept: (pair) => {
      keep(d, pair);
    },
    forget() {
      Object.assign(k, { epoch: k.epoch + 1, access: null, failures: 0, notBefore: 0 });
    },
    async settle() {
      await k.inFlight?.catch(() => undefined);
    },
  };
}
