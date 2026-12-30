/**
 * The session (T-910): sign-in through the system browser, the pairing exchange, cold start,
 * reinstall and sign-out. Screens get `view()`, `subscribe()` and the bearer `transport`; nothing
 * here returns a token (section 8).
 */
import {
  ApiError,
  authDevicesRevoke,
  authMe,
  authMobileToken,
  callRoute,
} from '@autopilot/contracts';
import { formDecode, formEncode, sameString } from './encoding';
import {
  next,
  STARTING,
  type SessionEvent,
  type SessionView,
  type SignedOutNotice,
} from './machine';
import { stampApp } from './app-stamp';
import { newPkce, newState } from './pkce';
import {
  normaliseSessionConfig,
  returnUrlOf,
  type SessionConfig,
  type SessionPorts,
} from './ports';
import { createTokenKeeper, pairingIdOf, type TokenKeeper } from './tokens';
import { createBearerTransport, type BearerTransport } from './transport';

export interface Session {
  view(): SessionView;
  subscribe(listener: (view: SessionView) => void): () => void;
  /** Cold start: the reinstall check, then a refresh and auth.me if a token is held. */
  start(): Promise<void>;
  signIn(): Promise<void>;
  /** Revokes this phone's pairing (best effort), then wipes everything. */
  signOut(): Promise<void>;
  /** This phone's pairing id, for marking it in the device list; null when signed out. */
  pairingId(): string | null;
  /** auth.me again: on return to the foreground from link_pending, or after an offline start. */
  recheck(): Promise<void>;
  readonly transport: BearerTransport;
}

/** A random RFC 9562 version 4 UUID (the installation id). */
function uuid4(bytes: Uint8Array): string {
  const b = Uint8Array.from(bytes);
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The code from the browser's return URL, or null: exact link, our `state`, and a `code`. */
export function codeFromReturn(url: string, returnUrl: string, state: string): string | null {
  const hash = url.indexOf('#');
  if (hash < 0 || url.slice(0, hash) !== returnUrl) return null;
  const got = formDecode(url.slice(hash + 1), ['code', 'state', 'error']);
  const theirs = got?.get('state');
  if (got === null || theirs === undefined || !sameString(theirs, state)) return null;
  // `error=access_denied`: the person declined on the web page.
  if (got.has('error')) return null;
  return got.get('code') ?? null;
}

/** What the steps below share: the ports, the token keeper and the state the session holds. */
interface Ctx {
  readonly ports: SessionPorts;
  readonly config: SessionConfig;
  readonly keeper: TokenKeeper;
  readonly transport: BearerTransport;
  view(): SessionView;
  dispatch(event: SessionEvent): void;
  wipe(notice: SignedOutNotice): Promise<void>;
  /** Bumped by every wipe, so work begun before it cannot store a token after it. */
  epoch(): number;
}

async function askMe(c: Ctx): Promise<void> {
  const at = c.epoch();
  try {
    const out = await callRoute(authMe, undefined, await c.transport.options());
    if (at === c.epoch())
      c.dispatch({ type: 'me', userId: out.userId, linkPending: out.linkPending });
  } catch (err) {
    if (at !== c.epoch()) return;
    // A 401 straight after a good refresh is definite; a 403 pending_deletion, 429 or 5xx is not.
    if (err instanceof ApiError && err.status === 401) await c.wipe('revoked');
    else c.dispatch({ type: 'offline' });
  }
}

/** The pairing exchange; false on any failure, which leaves no key behind. */
async function exchange(c: Ctx, code: string, codeVerifier: string, at: number): Promise<boolean> {
  const { ports, config } = c;
  try {
    const devicePublicJwk = await ports.deviceKey.create();
    const installationId = uuid4(ports.crypto.randomBytes(16));
    const pair = await callRoute(
      authMobileToken,
      {
        body: {
          code,
          codeVerifier,
          installationId,
          devicePublicJwk,
          ...(config.platform ? { platform: config.platform } : {}),
        },
      },
      {
        baseUrl: config.apiOrigin,
        fetch: ports.fetch,
        getAuth: () => ({}),
        validateResponses: config.validateResponses ?? false,
      },
    );
    const pairingId = pairingIdOf(pair.accessToken);
    if (pairingId === null || at !== c.epoch()) throw new Error('exchange abandoned');
    // The refresh token is stored before the access token is held (section 4 step 5).
    await ports.vault.write({ refreshToken: pair.refreshToken, pairingId, installationId });
    c.keeper.accept(pair);
    return true;
  } catch {
    ports.log?.('session.sign_in', 'exchange_failed');
    await ports.deviceKey.delete();
    return false;
  }
}

async function start(c: Ctx): Promise<void> {
  const { ports } = c;
  if (!(await ports.firstRun.isMarked())) {
    // Reinstall (section 7): wipe without reading the token, and only then write the marker.
    const held = await ports.vault.exists();
    await ports.vault.clear();
    await ports.deviceKey.delete();
    await ports.firstRun.mark();
    c.dispatch(held ? { type: 'wiped', notice: 'reinstalled' } : { type: 'empty' });
    return;
  }
  if (!(await ports.vault.exists())) {
    c.dispatch({ type: 'empty' });
    return;
  }
  const result = await c.keeper.refresh();
  if (result === 'ok') await askMe(c);
  else if (result === 'definite') await c.wipe('revoked');
  else c.dispatch({ type: 'offline' });
}

async function signIn(c: Ctx): Promise<void> {
  const { ports, config } = c;
  c.dispatch({ type: 'sign_in' });
  if (c.view().state !== 'signing_in') return;
  const at = c.epoch();
  const pkce = await newPkce(ports.crypto);
  const state = newState(ports.crypto);
  const returnUrl = returnUrlOf(config);
  const fragment = formEncode({
    redirect_uri: returnUrl,
    code_challenge: pkce.challenge,
    state,
    device_label: config.deviceLabel,
  });
  const result = await ports.browser.openAuthSession(
    `${config.webOrigin}/m/pair#${fragment}`,
    returnUrl,
  );
  const code = result.type === 'success' ? codeFromReturn(result.url, returnUrl, state) : null;
  if (code === null || at !== c.epoch()) {
    ports.log?.('session.sign_in', result.type === 'success' ? 'bad_return' : 'cancelled');
    c.dispatch({ type: 'sign_in_failed' });
    return;
  }
  if (await exchange(c, code, pkce.verifier, at)) await askMe(c);
  else c.dispatch({ type: 'sign_in_failed' });
}

async function signOut(c: Ctx): Promise<void> {
  const held = await c.ports.vault.read().catch(() => null);
  if (held !== null) {
    try {
      const opts = await c.transport.options();
      await callRoute(authDevicesRevoke, { params: { pairingId: held.pairingId } }, opts);
    } catch {
      c.ports.log?.('session.sign_out', 'revoke_failed');
    }
  }
  await c.wipe('signed_out');
}

type Listener = (view: SessionView) => void;

const subscribeTo = (listeners: Set<Listener>) => (listener: Listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The pairing id in the access token held now, or null when none is. */
function currentPairingId(keeper: TokenKeeper): string | null {
  const token = keeper.current();
  return token === null ? null : pairingIdOf(token);
}

export function createSession(given: SessionPorts, givenConfig: SessionConfig): Session {
  const config = normaliseSessionConfig(givenConfig);
  // Every call to the API carries the build's version and platform (T-914).
  const ports = stampApp(given, config);
  let view: SessionView = STARTING;
  const listeners = new Set<(v: SessionView) => void>();
  const keeper = createTokenKeeper(ports, config);
  let epoch = 0;
  let wiping: Promise<void> | null = null;

  const dispatch = (event: SessionEvent) => {
    const after = next(view, event);
    if (after === view) return;
    view = after;
    ports.log?.('session.state', after.state);
    for (const l of listeners) l(after);
  };

  const wipe = async (notice: SignedOutNotice): Promise<void> => {
    epoch += 1;
    keeper.forget();
    wiping ??= (async () => {
      await keeper.settle();
      await ports.vault.clear();
      await ports.deviceKey.delete();
      ports.onWipe?.();
    })().finally(() => {
      wiping = null;
    });
    await wiping;
    dispatch({ type: 'wiped', notice });
  };

  const transport = createBearerTransport({
    ports,
    config,
    keeper,
    signedIn: () => view.state === 'signed_in' || view.state === 'link_pending',
    onRefused: async () => {
      if (wiping === null && view.state !== 'signed_out') await wipe('revoked');
    },
  });

  const c: Ctx = {
    ports,
    config,
    keeper,
    transport,
    view: () => view,
    dispatch,
    wipe,
    epoch: () => epoch,
  };
  return {
    view: () => view,
    subscribe: subscribeTo(listeners),
    start: () => start(c),
    signIn: () => signIn(c),
    signOut: () => signOut(c),
    recheck: () => askMe(c),
    pairingId: () => currentPairingId(keeper),
    transport,
  };
}
