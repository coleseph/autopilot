import type { z } from 'zod';
import { ErrorBody, type ErrorCode } from './errors';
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
  /**
   * T-936 D9: told once when a call fails, with the contract's own id, so a caller never types a
   * route string. Throwing from it is ignored: the call's own error still reaches the caller.
   */
  onCallFailed?: (failure: CallFailure) => void;
}

/** A failed call, as T-936's `call.failed` event needs it: ids, numbers and enum values only. */
export interface CallFailure {
  /** The contract id, for example `applications.review`. */
  readonly route: string;
  /** 0 when no response came (network error, timeout, abort), otherwise the 4xx or 5xx status. */
  readonly status: number;
  /** The API's error code, or `none` when there was no response or no readable error body. */
  readonly errorCode: ErrorCode | 'none';
  readonly durationMs: number;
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

/** A failure's status for the report: 4xx and 5xx as they are, anything else as no response (0). */
const errorStatus = (status: number): number => (status >= 400 && status <= 599 ? status : 0);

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
  const started = Date.now();
  const failed = (status: number, errorCode: ErrorCode | 'none') => {
    try {
      opts.onCallFailed?.({
        route: contract.id,
        status,
        errorCode,
        durationMs: Date.now() - started,
      });
    } catch {
      // A reporter's fault never changes the call's outcome.
    }
  };
  let res: Response;
  try {
    res = await doFetch(url, init);
  } catch (err) {
    failed(0, 'none');
    throw err;
  }
  // Only the readiness probe answers 503 with its own body (which checks failed). On any other route
  // a 503 is an outage: read as a body it would pass for a success (T-811).
  const isError = !res.ok && !(res.status === 503 && contract.path === READINESS_PATH);
  let json: unknown;
  try {
    json = await res.json();
  } catch (err) {
    if (isError) failed(errorStatus(res.status), 'none');
    throw err;
  }
  if (isError) {
    const body = ErrorBody.safeParse(json);
    failed(errorStatus(res.status), body.success ? body.data.error.code : 'none');
    throw new ApiError(res.status, ErrorBody.parse(json));
  }
  return (opts.validateResponses ? contract.response.parse(json) : json) as CallResult<C>;
}
