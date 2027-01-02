/**
 * Calls from the employer app's server code to the employer API (T-965 D1, D6). The API owns every
 * cookie; this app only forwards the employer ones (`__Host-ape_*`) and echoes the CSRF cookie in
 * `x-csrf-token` on writes. No candidate cookie is ever forwarded: the employer origin never
 * receives one, and the filter below drops any other name even if it did.
 */
import type { ResponseOf, RouteContract } from '@autopilot/contracts/employer';
import { assertionHeader, type Visitor } from './client-assertion.js';

const EMPLOYER_COOKIE_PREFIX = '__Host-ape_';
export const CSRF_COOKIE = '__Host-ape_csrf';

/** Server-side origin of the employer API (`EMPLOYER_API_INTERNAL_ORIGIN`). Unset or malformed means none. */
export function employerApiOrigin(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const raw = env.EMPLOYER_API_INTERNAL_ORIGIN;
  if (raw === undefined || raw === '') return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    if (url.username !== '' || url.password !== '' || url.pathname !== '/') return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export function cookieValue(header: string, name: string): string | undefined {
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/** Only the employer cookies, in request-header form. */
export function forwardedCookies(header: string): string {
  return header
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p.startsWith(EMPLOYER_COOKIE_PREFIX) && p.includes('='))
    .join('; ');
}

/** Of the API's `Set-Cookie` headers, only the employer ones reach the browser. */
export function employerSetCookies(headers: Headers): string[] {
  return headers.getSetCookie().filter((c) => c.trimStart().startsWith(EMPLOYER_COOKIE_PREFIX));
}

/** The browser-facing origin check for state-changing route handlers. */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (origin === null || host === null) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export interface CallDeps {
  readonly origin: string | undefined;
  /** The incoming request's Cookie header; it is filtered before it is sent. */
  readonly cookieHeader: string;
  /** The visitor, for the signed address (T-802); without it the API sees only this task. */
  readonly visitor?: Visitor;
  readonly fetch?: typeof fetch;
}

export interface CallInput {
  readonly params?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

/** One field the API refused: a path and a code, never a text. */
export interface Issue {
  readonly path: string;
  readonly code: string;
}

export type CallResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code?: string;
      readonly issues?: readonly Issue[];
    };

/** Fills `:name` path parameters; each value is URI-encoded, so it can never add a segment. */
export function pathOf(path: string, params: Readonly<Record<string, string>> = {}): string {
  return path.replace(/:([A-Za-z]+)/g, (_m, name: string) => {
    const v = params[name];
    if (v === undefined) throw new Error(`missing path parameter ${name}`);
    return encodeURIComponent(v);
  });
}

const READS = new Set(['GET', 'HEAD']);

/**
 * One API call. The response is parsed with the contract's schema; anything else (a network error,
 * a non-2xx answer, a body that does not parse) is a failed result with no detail from the API.
 */
export async function call<C extends RouteContract>(
  contract: C,
  input: CallInput,
  deps: CallDeps,
): Promise<CallResult<ResponseOf<C>>> {
  if (deps.origin === undefined) return { ok: false, status: 503 };
  const path = pathOf(contract.path, input.params);
  const headers: Record<string, string> = {
    accept: 'application/json',
    cookie: forwardedCookies(deps.cookieHeader),
    ...(deps.visitor === undefined ? {} : assertionHeader(deps.visitor, contract.method, path)),
  };
  if (!READS.has(contract.method)) {
    const csrf = cookieValue(deps.cookieHeader, CSRF_COOKIE);
    if (csrf !== undefined) headers['x-csrf-token'] = decodeURIComponent(csrf);
  }
  if (input.body !== undefined) headers['content-type'] = 'application/json';
  try {
    const res = await (deps.fetch ?? fetch)(new URL(path, deps.origin), {
      method: contract.method,
      headers,
      ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      cache: 'no-store',
      redirect: 'manual',
    });
    if (!res.ok) return { ok: false, status: res.status, ...(await errorCode(res)) };
    const parsed = contract.response.safeParse(await res.json());
    return parsed.success
      ? { ok: true, value: parsed.data as ResponseOf<C> }
      : { ok: false, status: 502 };
  } catch {
    return { ok: false, status: 503 };
  }
}

/** What the API's refusal carries on: its code, and codes for the fields. Never its own text. */
async function errorCode(res: Response): Promise<{ code?: string; issues?: readonly Issue[] }> {
  try {
    const body = (await res.json()) as { error?: { code?: unknown; details?: unknown } };
    const code = body.error?.code;
    const details = body.error?.details;
    const issues = Array.isArray(details) ? details.flatMap(issueOf) : [];
    return {
      ...(typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? { code } : {}),
      ...(issues.length > 0 ? { issues } : {}),
    };
  } catch {
    return {};
  }
}

function issueOf(value: unknown): Issue[] {
  const { path, code } = (value ?? {}) as { path?: unknown; code?: unknown };
  if (typeof path !== 'string' || !/^[A-Za-z0-9_.-]{1,120}$/.test(path)) return [];
  return typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? [{ path, code }] : [];
}
