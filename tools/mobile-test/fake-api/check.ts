/**
 * The request half of the fake API (T-908 section 2): finds the contract, checks the audience and
 * the credential, and parses params, query and body with the contract's own Zod schemas. It is a
 * pure function of the request, so it is tested without a server. A request that breaks the
 * contract comes back as a `stop` with the violation to record.
 */
import { type ErrorCode, type RouteContract } from '@autopilot/contracts';
import type { z } from 'zod';
import { matchRoute, pathExists } from './match.js';
import type { Violation, ViolationKind } from './types.js';

/** The only credential the harness accepts: `Bearer fake.<uuid>` (T-904's fake bearer). */
export const FAKE_TOKEN =
  /^Bearer fake\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const FAKE_USER = '018f0000-0000-7000-8000-0000000000a1';

export interface Incoming {
  readonly method: string;
  readonly url: URL;
  readonly authorization: string | undefined;
  /** The request body as text, already read (and size-limited) by the server. */
  readonly raw: string;
}

export interface Stop {
  readonly status: number;
  readonly code: ErrorCode;
  readonly message: string;
  /** Absent for a plain 401 (no token), which is the protocol working, not a violation. */
  readonly violation?: { readonly kind: ViolationKind; readonly issues: Violation['issues'] };
  readonly contract: string | null;
  readonly userId: string | null;
}

export interface Ready {
  readonly contract: RouteContract;
  readonly userId: string | null;
  readonly request: { params?: unknown; query?: unknown; body?: unknown; userId: string };
}

export type Checked = { readonly stop: Stop } | { readonly ready: Ready };

export function issuesOf(error: z.ZodError): Violation['issues'] {
  return error.issues.map((i) => ({ path: i.path.join('.'), code: i.code }));
}

function queryObject(url: URL): Record<string, string | string[]> {
  const out = new Map<string, string | string[]>();
  for (const key of new Set(url.searchParams.keys())) {
    const all = url.searchParams.getAll(key);
    out.set(key, all.length === 1 ? (all[0] ?? '') : all);
  }
  return Object.fromEntries(out);
}

function stop(
  contract: string | null,
  userId: string | null,
  status: number,
  code: ErrorCode,
  message: string,
  violation?: Stop['violation'],
): Checked {
  return { stop: { status, code, message, contract, userId, ...(violation ? { violation } : {}) } };
}

function invalid(contract: string, userId: string | null, issues: Violation['issues']): Checked {
  return stop(contract, userId, 400, 'invalid_request', 'the request breaks its contract', {
    kind: 'bad_request',
    issues,
  });
}

function unknownRoute(incoming: Incoming): Checked {
  const known = pathExists(incoming.url.pathname);
  return stop(null, null, known ? 405 : 501, 'method_not_allowed', 'no such contract', {
    kind: 'unknown_route',
    issues: [],
  });
}

/** Credential: none is a plain 401; one that is not the fake bearer is also a violation. */
function credential(contract: RouteContract, incoming: Incoming): Checked | string | null {
  if (contract.auth.kind === 'public') return null;
  const header = incoming.authorization;
  const match = FAKE_TOKEN.exec(header ?? '');
  if (match) return match[1] ?? FAKE_USER;
  return stop(
    contract.id,
    null,
    401,
    'unauthenticated',
    'sign in',
    header === undefined ? undefined : { kind: 'bad_token', issues: [] },
  );
}

type Parsed = { readonly issues: Violation['issues'] } | { readonly value: object };

function parts(
  contract: RouteContract,
  incoming: Incoming,
  params: Record<string, string>,
): Parsed {
  const out: { params?: unknown; query?: unknown } = {};
  const url = incoming.url;
  if (contract.params) {
    const r = contract.params.safeParse(params);
    if (!r.success) return { issues: issuesOf(r.error) };
    out.params = r.data;
  }
  if (contract.query) {
    const r = contract.query.safeParse(queryObject(url));
    if (!r.success) return { issues: issuesOf(r.error) };
    out.query = r.data;
  } else if ([...url.searchParams.keys()].length > 0) {
    return { issues: [{ path: 'query', code: 'unrecognized_keys' }] };
  }
  return { value: out };
}

function body(contract: RouteContract, raw: string): Parsed {
  if (!contract.body) {
    const empty = raw.trim() === '' || raw.trim() === '{}';
    return empty ? { value: {} } : { issues: [{ path: 'body', code: 'unrecognized_keys' }] };
  }
  let parsed: unknown;
  try {
    parsed = raw === '' ? {} : JSON.parse(raw);
  } catch {
    return { issues: [{ path: 'body', code: 'invalid_json' }] };
  }
  const r = contract.body.safeParse(parsed);
  return r.success ? { value: { body: r.data } } : { issues: issuesOf(r.error) };
}

export function check(incoming: Incoming): Checked {
  const matched = matchRoute(incoming.method, incoming.url.pathname);
  if (!matched) return unknownRoute(incoming);
  const { contract, params } = matched;
  const auth = contract.auth;
  // A web-only or system route is a screen depending on something T-906 has not opened.
  if (
    auth.kind === 'system' ||
    auth.kind === 'guest' ||
    (auth.kind !== 'public' && !(auth.audiences as readonly string[]).includes('mobile'))
  ) {
    return stop(contract.id, null, 403, 'forbidden', 'route is not open to the mobile audience', {
      kind: 'audience',
      issues: [],
    });
  }
  const cred = credential(contract, incoming);
  if (cred !== null && typeof cred !== 'string') return cred;
  const userId = cred;

  const p = parts(contract, incoming, params);
  if ('issues' in p) return invalid(contract.id, userId, p.issues);
  const b = body(contract, incoming.raw);
  if ('issues' in b) {
    if (contract.body) return invalid(contract.id, userId, b.issues);
    return stop(contract.id, userId, 400, 'invalid_request', 'the request breaks its contract', {
      kind: 'unexpected_body',
      issues: b.issues,
    });
  }
  const request = { ...p.value, ...b.value, userId: userId ?? FAKE_USER };
  return { ready: { contract, userId, request } };
}
