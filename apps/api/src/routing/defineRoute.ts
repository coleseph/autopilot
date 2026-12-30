import {
  AppError,
  clientBucket,
  DEFAULT_BODY_LIMIT_BYTES,
  EXTENSION_VERSION_HEADER,
  MOBILE_PLATFORM_HEADER,
  MOBILE_VERSION_HEADER,
  MOBILE_PROOF_HEADER,
  MOBILE_PROOF_PATHS,
  EXTERNAL_BEARER_PATHS,
  MAX_BODY_LIMIT_BYTES,
  PUBLIC_PATH_ALLOWLIST,
  GUEST_PATH,
  GUEST_RATE_CLASSES,
  RAW_BODY_PATHS,
  REPORT_BODY_PATHS,
  SENSITIVE_FIELD_NAMES,
  type RouteContract,
} from '@autopilot/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { clearCookie, COOKIE, parseCookies, type CookieOptions } from '../auth/cookies';
import type { Principal, UserTx } from '../deps';
import { logSecurityEvent, zodIssues } from '../plugins/error-handler';
import { enforceAuthn } from './authz';
import { guestCaller, type GuestCaller } from './guest';
import { SubjectMismatchError, withSubject } from './subject';

export class RouteRegistrationError extends Error {
  constructor(contractId: string, reason: string) {
    super(`Route ${contractId} cannot be registered: ${reason}`);
    this.name = 'RouteRegistrationError';
  }
}

export const RATE_LIMITS = {
  default: { max: 300, timeWindow: '1 minute' },
  auth: { max: 10, timeWindow: '1 minute' },
  /** Session lookup (T-801): once per page render and server action, still per user. */
  session: { max: 600, timeWindow: '1 minute' },
  upload: { max: 20, timeWindow: '1 minute' },
  llm: { max: 30, timeWindow: '1 minute' },
  /** Public recipient opt-out (T-604): 5 per IP per hour; a global daily cap is enforced in the service. */
  optout: { max: 5, timeWindow: '1 hour' },
  /** Server-side document rendering (T-704): synchronous CPU work on every request. */
  render: { max: 10, timeWindow: '1 minute' },
  /** Posting reports (CO-16): a person reports a handful of postings, never dozens. */
  report: { max: 20, timeWindow: '1 hour' },
  /** CSP violation reports (T-804): a page can fire many at once; per IP, anonymous, tiny bodies. */
  csp: { max: 30, timeWindow: '1 minute' },
  /** Phone crash and health batches (T-936 D6): a flush a minute, more after a crash restart. Per user. */
  client_events: { max: 6, timeWindow: '1 minute' },
  /** T-951: careers pages a user adds, refused ones included; per user, fails closed with the limiter. */
  company_pages: { max: 20, timeWindow: '1 hour' },
  /** T-961 D11: search and role reads, 60 a minute per user; fails open to the local share (not in FAIL_CLOSED_CLASSES). */
  job_search: { max: 60, timeWindow: '1 minute' },
  /** T-863 D9: a visitor reads and saves facts; per address, shared by a campus or a career fair. */
  start: { max: 240, timeWindow: '1 minute' },
  start_message: { max: 120, timeWindow: '1 minute' },
  /** "Clear everything" has its own, so an address that used up `start` can still delete (W3 on #871). */
  start_clear: { max: 60, timeWindow: '1 minute' },
  /** T-965 D12, employer process only: organisations an employer user creates. Per user. */
  employer_org: { max: 5, timeWindow: '1 hour' },
  /** T-965 D12, employer process only: invitations sent, per organisation. */
  employer_invite: { max: 50, timeWindow: '1 day' },
  /** T-965 D12, employer process only: sign-in and invitation accept. */
  employer_auth: { max: 10, timeWindow: '1 minute' },
} as const;

type Shape<S> = S extends z.ZodType ? z.output<S> : undefined;
export interface HandlerContext<C extends RouteContract> {
  params: Shape<C['params']>;
  query: Shape<C['query']>;
  body: Shape<C['body']>;
  principal: Principal | null;
  /** Guest routes only (T-863): the visitor's cookie and signed address; null on every other route. */
  guest: C['auth'] extends { kind: 'guest' } ? GuestCaller : null;
  tx: UserTx | null;
  ip: string;
  traceId: string;
  /** Override the success status (e.g. 503 from /readyz). */
  setStatus(code: number): void;
  /** Request cookies (T-103). */
  cookies: Record<string, string>;
  userAgent: string;
  /** The browser extension's claimed version header (T-510 CO-8), or undefined. */
  extensionVersion: string | undefined;
  /** The phone app's claimed build version and platform headers (T-914), or undefined. */
  appVersion: string | undefined;
  appPlatform: string | undefined;
  /** The mobile refresh proof header, only on MOBILE_PROOF_PATHS (T-901 T2b); undefined elsewhere. */
  mobileProof: string | undefined;
  /**
   * The raw Authorization header, only on EXTERNAL_BEARER_PATHS (public routes that verify a
   * third party's token themselves); undefined on every other route.
   */
  authorization: string | undefined;
  /**
   * Only on RAW_BODY_PATHS: the exact request bytes and the caller's signature header, which the
   * handler verifies itself. Undefined on every other route (bodies there are parsed JSON).
   */
  rawBody: Buffer | undefined;
  signature: string | undefined;
  /** Queue a Set-Cookie for the response. */
  setCookie(name: string, value: string, options?: CookieOptions): void;
  clearCookie(name: string): void;
}
export interface RouteImpl<C extends RouteContract> {
  /** Required when auth.kind === 'owner'. Runs inside the user's RLS transaction. */
  ownership?: (tx: UserTx, principal: Principal, id: string) => Promise<boolean>;
  handler: (ctx: HandlerContext<C>) => Promise<z.input<C['response']>>;
}

const registered = new WeakMap<FastifyInstance, { ids: Set<string>; routes: Set<string> }>();

const toSnake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const SENSITIVE = new Set(SENSITIVE_FIELD_NAMES);

function isStrict(schema: z.ZodObject): boolean {
  return schema.def.catchall?._zod.def.type === 'never';
}

function pathAllowed(path: string): boolean {
  return PUBLIC_PATH_ALLOWLIST.some((p) =>
    p.endsWith('/*') ? path.startsWith(p.slice(0, -1)) : path === p,
  );
}

/** T-863 D9: a guest route has its own path and its own rate classes, and no other route has them. */
function guestRouteIssue({ auth, path, rateLimit }: RouteContract): string | null {
  const isGuest = auth.kind === 'guest';
  if (GUEST_RATE_CLASSES.includes(rateLimit) !== isGuest)
    return 'guest routes and guest rate classes go together';
  if ((path === GUEST_PATH || path.startsWith(`${GUEST_PATH}/`)) !== isGuest)
    return `guest routes live under ${GUEST_PATH}, and nothing else does`;
  if (isGuest && 'audiences' in auth) return 'a guest route takes no audiences';
  return null;
}

function validate(contract: RouteContract, app: FastifyInstance): void {
  const fail = (reason: string): never => {
    throw new RouteRegistrationError(contract.id, reason);
  };
  const kind = (contract.auth as { kind?: string } | undefined)?.kind;
  if (!kind || !['public', 'authenticated', 'owner', 'system', 'guest'].includes(kind))
    fail('missing authz declaration');
  const { auth } = contract;
  // Rule 8 (T-103, T-901 section 2.1): the extension cannot step up. A step-up route allows web, and
  // may allow mobile, which steps up only through its pairing-bound browser grant (X-AP-Step-Up).
  if (
    contract.stepUp &&
    !(
      (auth.kind === 'authenticated' || auth.kind === 'owner') &&
      auth.audiences.includes('web') &&
      auth.audiences.every((a) => a === 'web' || a === 'mobile')
    )
  ) {
    fail('stepUp routes must allow the web audience and otherwise only mobile');
  }
  if (
    (EXTERNAL_BEARER_PATHS as readonly string[]).includes(contract.path) &&
    auth.kind !== 'public'
  )
    fail('external bearer paths must be public');
  if (auth.kind === 'public' && !pathAllowed(contract.path))
    fail(`public route outside allowlist: ${contract.path}`);
  const guestIssue = guestRouteIssue(contract);
  if (guestIssue !== null) fail(guestIssue);
  if (auth.kind === 'owner' && !contract.params?.shape[auth.idParam])
    fail('idParam is not in params');
  for (const [where, schema] of [
    ['params', contract.params],
    ['query', contract.query],
  ] as const) {
    for (const key of Object.keys(schema?.shape ?? {})) {
      if (SENSITIVE.has(key) || SENSITIVE.has(toSnake(key)))
        fail(`sensitive field "${key}" in ${where}`);
    }
  }
  if (Object.hasOwn(RAW_BODY_PATHS, contract.path)) {
    if (auth.kind !== 'public') fail('raw-body paths must be public');
    if (contract.body) fail('raw-body paths take no body schema');
    if (contract.method !== 'POST') fail('raw-body paths are POST only');
  }
  if (contract.body && (contract.method === 'GET' || contract.method === 'DELETE'))
    fail('body on GET/DELETE');
  for (const [where, schema] of [
    ['params', contract.params],
    ['query', contract.query],
    ['body', contract.body],
  ] as const) {
    if (schema && !isStrict(schema)) fail(`${where} schema is not strict`);
  }
  if ((contract.bodyLimitBytes ?? 0) > MAX_BODY_LIMIT_BYTES) fail('bodyLimitBytes above 1 MiB');
  const seen = registered.get(app) ?? { ids: new Set<string>(), routes: new Set<string>() };
  registered.set(app, seen);
  const key = `${contract.method} ${contract.path}`;
  if (seen.ids.has(contract.id) || seen.routes.has(key)) fail('duplicate route id or method+path');
  seen.ids.add(contract.id);
  seen.routes.add(key);
}

function parse<S extends z.ZodObject>(
  schema: S | undefined,
  value: unknown,
): z.output<S> | undefined {
  if (!schema) return undefined;
  const result = schema.safeParse(value ?? {});
  if (!result.success)
    throw new AppError('invalid_request', 'Request validation failed', zodIssues(result.error));
  return result.data;
}

/** The only way to register a route: enforces the authorization contract at registration time. */
export function defineRoute<const C extends RouteContract>(
  app: FastifyInstance,
  contract: C,
  impl: RouteImpl<C>,
): void {
  validate(contract, app);
  if (contract.auth.kind === 'owner' && !impl.ownership) {
    throw new RouteRegistrationError(contract.id, 'owner route without ownership function');
  }
  const rate = contract.rateLimit ?? 'default';
  const isGuest = contract.auth.kind === 'guest';
  const externalBearer = (EXTERNAL_BEARER_PATHS as readonly string[]).includes(contract.path);
  const rawHeader = Object.hasOwn(RAW_BODY_PATHS, contract.path)
    ? RAW_BODY_PATHS[contract.path as keyof typeof RAW_BODY_PATHS]
    : null;
  const reportTypes: readonly string[] | null = Object.hasOwn(REPORT_BODY_PATHS, contract.path)
    ? REPORT_BODY_PATHS[contract.path as keyof typeof REPORT_BODY_PATHS]
    : null;
  const run = async (req: FastifyRequest, reply: FastifyReply) => {
    // The app resolves no principal for a guest route; this holds also if that ever changes.
    const principal = isGuest ? null : req.principal;
    const cookies = parseCookies(req.headers.cookie);
    const base = {
      params: parse(contract.params, req.params),
      query: parse(contract.query, req.query),
      body: parse(contract.body, contract.body ? (req.body ?? undefined) : undefined),
      principal,
      ip: req.client.ip ?? '',
      traceId: req.id,
      setStatus: (code: number) => void reply.status(code),
      guest: isGuest ? guestCaller(cookies[COOKIE.start], req.client) : null,
      cookies: isGuest ? {} : cookies,
      userAgent: req.client.ua,
      extensionVersion: singleHeader(req.headers[EXTENSION_VERSION_HEADER]),
      appVersion: singleHeader(req.headers[MOBILE_VERSION_HEADER]),
      appPlatform: singleHeader(req.headers[MOBILE_PLATFORM_HEADER]),
      mobileProof: (MOBILE_PROOF_PATHS as readonly string[]).includes(contract.path)
        ? singleHeader(req.headers[MOBILE_PROOF_HEADER])
        : undefined,
      authorization: externalBearer ? req.headers.authorization : undefined,
      rawBody:
        (rawHeader !== null || reportTypes !== null) && Buffer.isBuffer(req.body)
          ? req.body
          : undefined,
      signature: rawHeader !== null ? singleHeader(req.headers[rawHeader]) : undefined,
      setCookie: (name: string, value: string, options?: CookieOptions) => {
        req.pendingCookies.push({ name, value, options: options ?? {} });
      },
      clearCookie: (name: string) => void req.pendingCookies.push(clearCookie(name)),
    } as unknown as Omit<HandlerContext<C>, 'tx'>;
    const dispatch = async (): Promise<unknown> => {
      let result: unknown;
      if (principal && contract.auth.kind !== 'public' && contract.externalIo) {
        // Ownership in a short transaction; the handler (external I/O) runs after it closes.
        if (contract.auth.kind === 'owner') {
          const id = (base.params as Record<string, string>)[contract.auth.idParam] ?? '';
          const owned = await app.autopilot.db.withUserTx(
            principal.userId,
            (tx) => impl.ownership?.(tx, principal, id) ?? Promise.resolve(false),
          );
          if (!owned) {
            logSecurityEvent(app, req, 'ownership_denied', {
              resourceKind: contract.auth.resource,
            });
            throw new AppError('not_found', 'Not found');
          }
        }
        result = await impl.handler({ ...base, tx: null });
      } else if (principal && contract.auth.kind !== 'public') {
        result = await app.autopilot.db.withUserTx(principal.userId, async (tx) => {
          if (contract.auth.kind === 'owner') {
            const id = (base.params as Record<string, string>)[contract.auth.idParam] ?? '';
            // Missing and foreign resources are indistinguishable: 404, never 403.
            if (!(await impl.ownership?.(tx, principal, id))) {
              logSecurityEvent(app, req, 'ownership_denied', {
                resourceKind: contract.auth.resource,
              });
              throw new AppError('not_found', 'Not found');
            }
          }
          // T-705 D6: a signed-in web or app request marks the user active (at most one write per
          // UTC day; T-906: the app plans no background calls). Extension calls do not: an
          // installed extension polling is not the user being active.
          if (principal.audience === 'web' || principal.audience === 'mobile')
            await app.autopilot.db.markActive?.(tx, principal.userId);
          return impl.handler({ ...base, tx });
        });
      } else {
        result = await impl.handler({ ...base, tx: null });
      }
      return result;
    };
    let result: unknown;
    if (principal && contract.auth.kind !== 'public') {
      // CO-19: every key operation in this request must be for the authenticated subject.
      try {
        result = await withSubject(principal.userId, dispatch);
      } catch (err) {
        if (err instanceof SubjectMismatchError) {
          logSecurityEvent(app, req, 'subject_mismatch', { operation: err.operation });
        }
        throw err;
      }
    } else {
      result = await dispatch();
    }
    return contract.response.parse(result); // strips undeclared keys (S2)
  };
  const register = (target: FastifyInstance) =>
    target.route({
      method: contract.method,
      url: contract.path,
      bodyLimit: contract.bodyLimitBytes ?? DEFAULT_BODY_LIMIT_BYTES,
      config: {
        autopilotContract: contract, // an onRoute hook rejects routes without it
        rateLimit:
          rate === 'none'
            ? false
            : {
                ...RATE_LIMITS[rate],
                keyGenerator: rateKey,
              },
      },
      onRequest: async (req) => {
        const csrf = req.headers['x-csrf-token'];
        try {
          enforceAuthn(
            contract,
            req.principal,
            req.method,
            typeof csrf === 'string' ? csrf : undefined,
            Math.floor(Date.now() / 1000),
          );
        } catch (err) {
          if (err instanceof AppError && err.code === 'pending_deletion' && req.principal) {
            // Audited at most once per session (T-810); a failed write never changes the answer.
            await app.autopilot.principals
              .pendingDeletionRefused?.(req.principal, { traceId: req.id })
              .catch((auditErr: unknown) => {
                app.autopilot.logger.error({ traceId: req.id, err: auditErr }, 'audit failed');
              });
          }
          throw err;
        }
      },
      handler: run,
    });
  if (rawHeader === null && reportTypes === null) {
    register(app);
    return;
  }
  // Encapsulated so the buffer parser applies to this route only; every other route keeps JSON.
  void app.register((child, _opts, done) => {
    child.removeAllContentTypeParsers();
    for (const type of reportTypes ?? ['application/json']) {
      child.addContentTypeParser(type, { parseAs: 'buffer' }, (_req, body, next) => {
        next(null, body);
      });
    }
    register(child);
    done();
  });
}

function singleHeader(v: string | string[] | undefined): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function rateKey(req: FastifyRequest): string {
  return req.principal ? `u:${req.principal.userId}` : clientBucket(req.client.ip);
}
