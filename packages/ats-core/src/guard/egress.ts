/**
 * Egress guard (T-008), for every server process (workers and API, T-701).
 *
 * Outside prod, workers may reach only loopback fixtures and the hosts named
 * in `extraAllowedHosts` (for example AWS service endpoints). Known
 * real-employer and job-board domains are refused even if someone adds them
 * to the allowlist. Installing the guard wraps `globalThis.fetch` and the
 * `node:http` / `node:https` request functions, so libraries that do their
 * own I/O are covered too. In prod it installs nothing; prod egress is
 * enforced by infrastructure (T-006) and the SubmitGate.
 *
 * This is one layer of defence in depth, not the only one: the network
 * policy in T-006 and CI's blocked egress are the others.
 */
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import {
  consoleGuardLogger,
  currentDeployment,
  isFixtureHost,
  isKnownEmployerHost,
  matchesDomain,
  normalizedHost,
  type Deployment,
  type GuardLogger,
} from './index.js';

export class EgressBlockedError extends Error {
  readonly host: string | null;
  constructor(host: string | null, reason: string) {
    super(`Egress blocked outside prod: ${host ?? '<unparseable>'} (${reason})`);
    this.name = 'EgressBlockedError';
    this.host = host;
  }
}

export interface EgressPolicy {
  readonly deployment: Deployment;
  /** Exact hosts or `*.domain` suffixes allowed in non-prod in addition to fixtures. */
  readonly extraAllowedHosts?: readonly string[];
}

export type EgressVerdict =
  { allowed: true } | { allowed: false; host: string | null; reason: string };

function onAllowlist(host: string, allow: readonly string[]): boolean {
  return allow.some((entry) =>
    entry.startsWith('*.') ? matchesDomain(host, entry.slice(2)) : host === entry.toLowerCase(),
  );
}

/** Pure decision for one outbound URL. */
export function checkEgress(policy: EgressPolicy, target: URL | string): EgressVerdict {
  if (policy.deployment.isProd) return { allowed: true };
  const host = normalizedHost(target);
  if (host === null) return { allowed: false, host, reason: 'unparseable URL' };
  if (isFixtureHost(target)) return { allowed: true };
  if (isKnownEmployerHost(target))
    return { allowed: false, host, reason: 'real employer / job board' };
  if (onAllowlist(host, policy.extraAllowedHosts ?? [])) return { allowed: true };
  return { allowed: false, host, reason: 'not on the non-prod allowlist' };
}

type FetchFn = typeof globalThis.fetch;
type FetchInit = NonNullable<Parameters<FetchFn>[1]>;

/** Hops the guarded fetch follows itself (each one re-checked). */
export const MAX_REDIRECTS = 10;

function requestUrl(input: Parameters<FetchFn>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function block(logger: GuardLogger, verdict: EgressVerdict, via: string): EgressBlockedError {
  if (verdict.allowed) throw new Error('block() called for an allowed verdict');
  logger.warn('egress.blocked', { host: verdict.host, reason: verdict.reason, via });
  return new EgressBlockedError(verdict.host, verdict.reason);
}

function redirectMode(
  input: Parameters<FetchFn>[0],
  init: FetchInit | undefined,
): NonNullable<FetchInit['redirect']> {
  if (init?.redirect) return init.redirect;
  return input instanceof Request ? input.redirect : 'follow';
}

/** Init for the next hop, following the fetch spec's method rewrite for 301/302/303. */
function nextHopInit(
  status: number,
  method: string,
  init: FetchInit | undefined,
): FetchInit & { method: string } {
  const rewrite =
    status === 303 ? method !== 'HEAD' : (status === 301 || status === 302) && method === 'POST';
  if (rewrite) {
    return { ...init, body: null, method: 'GET', redirect: 'manual' };
  }
  if (init?.body instanceof ReadableStream) {
    throw new TypeError('cannot follow a redirect with a streamed body');
  }
  return { ...init, method, redirect: 'manual' };
}

/** The fetch spec's redirect statuses; any other 3xx, Location or not, is a final response. */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/**
 * A fetch that applies the policy before any network I/O. Redirects are never
 * left to undici: in follow mode every Location is checked before the next hop.
 */
export function createGuardedFetch(
  policy: EgressPolicy,
  inner: FetchFn,
  logger: GuardLogger,
): FetchFn {
  return async (input, init) => {
    let url = requestUrl(input);
    const first = checkEgress(policy, url);
    if (!first.allowed) throw block(logger, first, 'fetch');
    const mode = redirectMode(input, init);
    if (mode !== 'follow') return inner(input, { ...init, redirect: mode });
    let method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    let response = await inner(input, { ...init, redirect: 'manual' });
    let hopInit = init;
    for (let hop = 0; REDIRECT_STATUSES.has(response.status); hop++) {
      const location = response.headers.get('location');
      if (location === null) return response;
      if (hop >= MAX_REDIRECTS) throw new TypeError(`too many redirects (> ${MAX_REDIRECTS})`);
      const next = new URL(location, url).href;
      const verdict = checkEgress(policy, next);
      if (!verdict.allowed) throw block(logger, verdict, 'fetch:redirect');
      const nextInit = nextHopInit(response.status, method, hopInit);
      hopInit = nextInit;
      method = nextInit.method;
      await response.body?.cancel();
      url = next;
      response = await inner(url, hopInit);
    }
    return response;
  };
}

type RequestFn = typeof http.request;

interface NodeRequestOptions {
  protocol?: string | null;
  hostname?: string | null;
  host?: string | null;
  lookup?: unknown;
  createConnection?: unknown;
}

function isOptions(value: unknown): value is NodeRequestOptions {
  return typeof value === 'object' && value !== null && !(value instanceof URL);
}

function bracket(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

/**
 * The URL Node will actually connect to. Mirrors Node's merge: with
 * `request(url, options)`, `options.hostname`/`host`/`protocol` override the URL.
 */
export function effectiveNodeRequestUrl(args: readonly unknown[], defaultProtocol: string): string {
  const [first, second] = args;
  const base =
    typeof first === 'string' ? new URL(first) : first instanceof URL ? new URL(first.href) : null;
  const opts = isOptions(first) ? first : isOptions(second) ? second : {};
  const protocol = opts.protocol ?? base?.protocol ?? defaultProtocol;
  const host = opts.hostname ?? opts.host ?? base?.hostname ?? 'localhost';
  return `${protocol}//${bracket(host)}/`;
}

function guardNodeRequest(
  policy: EgressPolicy,
  inner: RequestFn,
  protocol: string,
  logger: GuardLogger,
) {
  const via = `node:${protocol}`;
  return function guarded(this: unknown, ...args: unknown[]) {
    const opts = [args[0], args[1]].find(isOptions);
    if (opts && (opts.lookup !== undefined || opts.createConnection !== undefined)) {
      // A custom resolver or socket factory could send a "loopback" request anywhere.
      throw block(
        logger,
        { allowed: false, host: null, reason: 'custom lookup/createConnection' },
        via,
      );
    }
    let url: string;
    try {
      url = effectiveNodeRequestUrl(args, protocol);
    } catch {
      throw block(logger, { allowed: false, host: null, reason: 'unparseable URL' }, via);
    }
    const verdict = checkEgress(policy, url);
    if (!verdict.allowed) throw block(logger, verdict, via);
    return Reflect.apply(inner, this, args) as ReturnType<RequestFn>;
  } as RequestFn;
}

export interface InstalledEgressGuard {
  readonly active: boolean;
  uninstall(): void;
}

export interface InstallOptions {
  readonly deployment?: Deployment;
  readonly extraAllowedHosts?: readonly string[];
  readonly logger?: GuardLogger;
}

/** Call once at worker start-up, before any I/O. No-op in prod. */
export function installEgressGuard(options: InstallOptions = {}): InstalledEgressGuard {
  const deployment = options.deployment ?? currentDeployment();
  if (deployment.isProd) return { active: false, uninstall: () => undefined };
  const logger = options.logger ?? consoleGuardLogger;
  const policy: EgressPolicy = { deployment, extraAllowedHosts: options.extraAllowedHosts ?? [] };
  const saved = {
    fetch: globalThis.fetch,
    httpRequest: http.request,
    httpGet: http.get,
    httpsRequest: https.request,
    httpsGet: https.get,
  };
  globalThis.fetch = createGuardedFetch(policy, saved.fetch, logger);
  http.request = guardNodeRequest(policy, saved.httpRequest, 'http:', logger);
  http.get = guardNodeRequest(policy, saved.httpGet, 'http:', logger);
  https.request = guardNodeRequest(policy, saved.httpsRequest, 'https:', logger);
  https.get = guardNodeRequest(policy, saved.httpsGet, 'https:', logger);
  syncBuiltinESMExports();
  logger.info('egress.guard_installed', { env: deployment.env });
  return {
    active: true,
    uninstall: () => {
      globalThis.fetch = saved.fetch;
      http.request = saved.httpRequest;
      http.get = saved.httpGet;
      https.request = saved.httpsRequest;
      https.get = saved.httpsGet;
      syncBuiltinESMExports();
    },
  };
}
