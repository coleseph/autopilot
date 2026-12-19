/**
 * Worker egress guard (T-008).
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
} from '@autopilot/ats-core';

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

function requestUrl(input: Parameters<FetchFn>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/** A fetch that applies the policy before any network I/O. */
export function createGuardedFetch(
  policy: EgressPolicy,
  inner: FetchFn,
  logger: GuardLogger,
): FetchFn {
  return (input, init) => {
    const url = requestUrl(input);
    const verdict = checkEgress(policy, url);
    if (!verdict.allowed) {
      logger.warn('egress.blocked', { host: verdict.host, reason: verdict.reason, via: 'fetch' });
      return Promise.reject(new EgressBlockedError(verdict.host, verdict.reason));
    }
    return inner(input, init);
  };
}

type RequestFn = typeof http.request;

function nodeRequestUrl(args: unknown[], defaultProtocol: string): string {
  const [first] = args;
  if (typeof first === 'string') return first;
  if (first instanceof URL) return first.href;
  const opts = (first ?? {}) as {
    protocol?: string;
    hostname?: string | null;
    host?: string | null;
  };
  const host = opts.hostname ?? opts.host ?? 'localhost';
  return `${opts.protocol ?? defaultProtocol}//${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}/`;
}

function guardNodeRequest(
  policy: EgressPolicy,
  inner: RequestFn,
  protocol: string,
  logger: GuardLogger,
) {
  return function guarded(this: unknown, ...args: unknown[]) {
    const verdict = checkEgress(policy, nodeRequestUrl(args, protocol));
    if (!verdict.allowed) {
      logger.warn('egress.blocked', {
        host: verdict.host,
        reason: verdict.reason,
        via: `node:${protocol}`,
      });
      throw new EgressBlockedError(verdict.host, verdict.reason);
    }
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
