/**
 * The background's API client (T-408 §4, §6). Only the background talks to the API; it sends
 * the extension bearer token and nothing else. A 401 on an authenticated call forces one refresh
 * and one retry; a second 401 means the pairing is gone.
 */
import {
  ApiError,
  authExtensionRefresh,
  authExtensionToken,
  callRoute,
  EXTENSION_VERSION_HEADER,
  type ArgsTuple,
  type CallResult,
  type RouteContract,
} from '@autopilot/contracts';
import { NotPairedError, RefreshRejectedError, type TokenPair, type TokenStore } from './tokens.js';

export interface ApiDeps {
  readonly apiOrigin: string;
  readonly fetch: typeof fetch;
  /** Validate responses against the contract (dev and test builds). */
  readonly validateResponses: boolean;
  /** This build's manifest version, sent on every call so the API can retire old builds (CO-8). */
  readonly version: string;
}

/** The API refused this build as too old (426): the user must update the extension. */
export class ExtensionOutdatedError extends Error {
  constructor() {
    super('extension outdated');
    this.name = 'ExtensionOutdatedError';
  }
}

const versionHeader = (deps: ApiDeps) => ({ [EXTENSION_VERSION_HEADER]: deps.version });

const opts = (deps: ApiDeps) => ({
  baseUrl: deps.apiOrigin,
  fetch: deps.fetch,
  validateResponses: deps.validateResponses,
  getAuth: () => versionHeader(deps),
});

const outdated = (err: unknown): boolean => err instanceof ApiError && err.status === 426;

/** Exchanges a pairing code (with its PKCE verifier) for a token pair. */
export async function exchangeCode(
  deps: ApiDeps,
  code: string,
  codeVerifier: string,
  installationId?: string,
): Promise<TokenPair> {
  try {
    return await callRoute(
      authExtensionToken,
      { body: { code, codeVerifier, ...(installationId === undefined ? {} : { installationId }) } },
      opts(deps),
    );
  } catch (err) {
    if (outdated(err)) throw new ExtensionOutdatedError();
    throw err;
  }
}

/** Refresh for the token store: maps a refused refresh to RefreshRejectedError. */
export async function refreshTokens(deps: ApiDeps, refreshToken: string): Promise<TokenPair> {
  try {
    return await callRoute(authExtensionRefresh, { body: { refreshToken } }, opts(deps));
  } catch (err) {
    if (outdated(err)) throw new ExtensionOutdatedError();
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      throw new RefreshRejectedError();
    }
    throw err;
  }
}

export interface AuthedApi {
  call<C extends RouteContract>(contract: C, ...args: ArgsTuple<C>): Promise<CallResult<C>>;
}

export function createAuthedApi(deps: ApiDeps, tokens: TokenStore): AuthedApi {
  const once = async <C extends RouteContract>(
    contract: C,
    args: Parameters<typeof callRoute>[1],
    forceRefresh: boolean,
  ) => {
    const token = await tokens.accessToken({ forceRefresh });
    return callRoute(contract, args, {
      ...opts(deps),
      getAuth: () => ({ ...versionHeader(deps), authorization: `Bearer ${token}` }),
    });
  };
  return {
    async call(contract, ...args) {
      const a = args[0] as Parameters<typeof callRoute>[1];
      try {
        return await once(contract, a, false);
      } catch (err) {
        // An outdated build keeps its pairing: updating the extension is enough.
        if (outdated(err)) throw new ExtensionOutdatedError();
        if (!(err instanceof ApiError) || err.status !== 401) throw err;
      }
      try {
        return await once(contract, a, true);
      } catch (err) {
        if (outdated(err)) throw new ExtensionOutdatedError();
        if (err instanceof ApiError && err.status === 401) {
          await tokens.revoke();
          throw new NotPairedError();
        }
        throw err;
      }
    },
  };
}
