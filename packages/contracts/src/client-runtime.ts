import type { z } from 'zod';
import { ErrorBody } from './errors';
import type { RouteContract } from './route';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ErrorBody,
  ) {
    super(`${body.error.code}: ${body.error.message}`);
    this.name = 'ApiError';
  }
}

export interface ClientOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  /** Extra headers (extension bearer token, CSRF token). Never put S2/S3 data here. */
  getAuth?: () => Record<string, string> | Promise<Record<string, string>>;
  /**
   * T-802: headers that depend on the request itself (the web task's signed client assertion binds
   * the method and path). Merged after `getAuth`; never put S2/S3 data here.
   */
  signRequest?: (method: string, path: string) => Record<string, string>;
  /** Validate responses with the contract's Zod schema. Enable in dev/test, skip in prod builds. */
  validateResponses?: boolean;
}

type Opt<K extends string, S> = S extends z.ZodType
  ? { [P in K]: z.input<S> }
  : { [P in K]?: never };
export type CallArgs<C extends RouteContract> = Opt<'params', C['params']> &
  Opt<'query', C['query']> &
  Opt<'body', C['body']>;
/** Args are optional only when the route takes no params, query or body. */
export type ArgsTuple<C extends RouteContract> =
  object extends CallArgs<C> ? [args?: CallArgs<C>] : [args: CallArgs<C>];
export type CallResult<C extends RouteContract> = z.output<C['response']>;

const READINESS_PATH = '/readyz';

function fill(path: string, params: Record<string, unknown> | undefined): string {
  return path.replace(/:([A-Za-z0-9_]+)/g, (_m, name: string) =>
    encodeURIComponent(String(params?.[name])),
  );
}

function queryString(query: Record<string, unknown> | undefined): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined) continue;
    for (const item of Array.isArray(v) ? (v as unknown[]) : [v]) sp.append(k, String(item));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export async function callRoute<C extends RouteContract>(
  contract: C,
  callArgs:
    | { params?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown }
    | undefined,
  opts: ClientOptions,
): Promise<CallResult<C>> {
  const args = callArgs ?? {};
  const doFetch = opts.fetch ?? fetch;
  const headers: Record<string, string> = {
    accept: 'application/json',
    ...(await opts.getAuth?.()),
  };
  const path = fill(contract.path, args.params);
  Object.assign(headers, opts.signRequest?.(contract.method, path));
  const init: RequestInit = { method: contract.method, headers };
  if (args.body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(args.body);
  }
  const url = opts.baseUrl.replace(/\/$/, '') + path + queryString(args.query);
  const res = await doFetch(url, init);
  const json: unknown = await res.json();
  // Only the readiness probe answers 503 with its own body (which checks failed). On any other route
  // a 503 is an outage: read as a body it would pass for a success (T-811).
  if (!res.ok && !(res.status === 503 && contract.path === READINESS_PATH)) {
    throw new ApiError(res.status, ErrorBody.parse(json));
  }
  return (opts.validateResponses ? contract.response.parse(json) : json) as CallResult<C>;
}
