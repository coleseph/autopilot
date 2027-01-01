/**
 * The employer process's only way to register a route (T-965 D2, D6). It refuses at registration
 * any contract that is not on the employer side: a candidate policy kind, a candidate audience, or
 * a public path outside EMPLOYER_PUBLIC_PATHS. At request time it refuses every principal that is
 * not an employer one (401), checks CSRF on unsafe methods, and runs the handler inside
 * withEmployerTx. For an org_member route the organisation is the `orgId` path parameter; a caller
 * who is not a live member of it gets 404, the same as for an organisation that does not exist,
 * and a member whose role the route does not admit gets 403.
 */
import {
  AppError,
  assertSingleAudience,
  DEFAULT_BODY_LIMIT_BYTES,
  MAX_BODY_LIMIT_BYTES,
  policySide,
  type OrgRole,
  type RouteContract,
} from '@autopilot/contracts';
import { EMPLOYER_PUBLIC_PATHS, REACHES_CANDIDATES_PATH } from '@autopilot/contracts/employer';
import {
  NotOrgMemberError,
  OrgKindError,
  OrgUnverifiedError,
  requireOrgKind,
  requireVerifiedOrg,
  type Tx,
} from '@autopilot/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { parseCookies, safeEqual, type SetCookie } from '../auth/cookies';
import { zodIssues } from '../plugins/error-handler';
import { RATE_LIMITS } from '../routing/defineRoute';
import type { EmployerDeps, EmployerPrincipal } from './types';

class EmployerRouteError extends Error {
  constructor(contractId: string, reason: string) {
    super(`Employer route ${contractId} cannot be registered: ${reason}`);
    this.name = 'EmployerRouteError';
  }
}

type Shape<S> = S extends z.ZodType ? z.output<S> : undefined;
interface EmployerContext<C extends RouteContract> {
  readonly params: Shape<C['params']>;
  readonly body: Shape<C['body']>;
  readonly principal: EmployerPrincipal;
  readonly tx: Tx;
  /** The caller's role in the route's organisation; null on routes with no organisation. */
  readonly role: OrgRole | null;
  readonly traceId: string;
}

interface EmployerAuthContext<C extends RouteContract> {
  readonly query: Shape<C['query']>;
  /** Null on the public sign-in and callback routes. */
  readonly principal: EmployerPrincipal | null;
  readonly cookies: Record<string, string>;
  readonly client: { readonly ip: string; readonly userAgent: string };
  setCookie(cookie: SetCookie): void;
  readonly traceId: string;
}

export interface EmployerAuthRouteImpl<C extends RouteContract> {
  handler: (ctx: EmployerAuthContext<C>) => Promise<z.input<C['response']>>;
}

export interface EmployerRouteImpl<C extends RouteContract> {
  handler: (ctx: EmployerContext<C>) => Promise<z.input<C['response']>>;
}

/** Sign-in, callback and sign-out: no transaction around them (defineEmployerAuthRoute). */
const AUTH_PREFIX = '/v1/employer/auth/';
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
const isStrict = (s: z.ZodObject) => s.def.catchall?._zod.def.type === 'never';
const registered = new WeakMap<FastifyInstance, Set<string>>();

function publicPathAllowed(path: string): boolean {
  return EMPLOYER_PUBLIC_PATHS.some((p) =>
    p.endsWith('/*') ? path.startsWith(p.slice(0, -1)) : path === p,
  );
}

/**
 * T-966 D6, default-deny: an organisation route states whether it needs a verified organisation,
 * `true` or `false`, so a later route cannot skip the choice. `false` is refused on a path that
 * reaches candidates (the second check), and `true` only makes sense on an organisation route.
 */
function assertVerifiedGate(contract: RouteContract, fail: (reason: string) => never): void {
  const gate = contract.requiresVerifiedOrg;
  if (contract.auth.kind !== 'org_member') {
    if (gate !== undefined) fail('requiresVerifiedOrg is for organisation routes (org_member)');
    if (contract.requiresOrgKind !== undefined)
      fail('requiresOrgKind is for organisation routes (org_member)');
    return;
  }
  if (gate === undefined) fail('an organisation route states requiresVerifiedOrg (true or false)');
  if (!gate && REACHES_CANDIDATES_PATH.test(contract.path))
    fail('a route that publishes, receives or invites candidates sets requiresVerifiedOrg: true');
  const kinds = contract.requiresOrgKind;
  if (kinds !== undefined && kinds.length === 0) fail('requiresOrgKind names at least one kind');
  if (kinds === undefined && REACHES_CANDIDATES_PATH.test(contract.path))
    fail('a route that publishes, receives or invites candidates states requiresOrgKind');
}

/** Refuses a contract that does not belong in the employer process. Exported for the start check. */
export function assertEmployerContract(contract: RouteContract): void {
  const fail = (reason: string): never => {
    throw new EmployerRouteError(contract.id, reason);
  };
  const { auth } = contract;
  try {
    assertSingleAudience(contract.id, auth);
  } catch (err) {
    fail((err as Error).message);
  }
  const side = policySide(auth);
  if (side === 'candidate') fail('a candidate route is never served by the employer process');
  if (auth.kind === 'guest') fail('guest routes are not served by the employer process');
  if (auth.kind === 'system') fail('system routes are not served by the employer process');
  if (auth.kind === 'public' && !publicPathAllowed(contract.path))
    fail(`public route outside the employer allowlist: ${contract.path}`);
  if (!contract.path.startsWith('/v1/employer/') && auth.kind !== 'public')
    fail('employer routes live under /v1/employer/');
  if (auth.kind === 'org_member' && !contract.params?.shape['orgId'])
    fail('an org_member route takes the organisation as the orgId path parameter');
  if (contract.stepUp) fail('employer step-up is not built yet (design O3)');
  assertVerifiedGate(contract, fail);
  // Only sign-in, its callback and sign-out talk to the provider, so only they run outside a
  // transaction, and only the callback takes a query (the provider's code and state).
  const authPath = contract.path.startsWith(AUTH_PREFIX);
  if (authPath !== (contract.externalIo === true))
    fail(`externalIo is for ${AUTH_PREFIX} routes only, and every one of them sets it`);
  if (contract.query && !authPath) fail('employer routes take no query (none needs one yet)');
  if (contract.body && (contract.method === 'GET' || contract.method === 'DELETE'))
    fail('body on GET/DELETE');
  for (const schema of [contract.params, contract.body])
    if (schema && !isStrict(schema)) fail('params and body schemas are strict');
  if ((contract.bodyLimitBytes ?? 0) > MAX_BODY_LIMIT_BYTES) fail('bodyLimitBytes above 1 MiB');
}

function parse<S extends z.ZodObject>(schema: S | undefined, value: unknown) {
  if (!schema) return undefined;
  const r = schema.safeParse(value ?? {});
  if (!r.success)
    throw new AppError('invalid_request', 'Request validation failed', zodIssues(r.error));
  return r.data;
}

function authn(contract: RouteContract, req: FastifyRequest): EmployerPrincipal | null {
  if (contract.auth.kind === 'public') return null;
  const p = req.employerPrincipal;
  // A candidate token or cookie never resolves to an employer principal, so it lands here: 401.
  if (p?.audience !== 'employer') throw new AppError('unauthenticated', 'Authentication required');
  if (!SAFE.has(req.method)) {
    const header = req.headers['x-csrf-token'];
    if (!p.csrfToken || typeof header !== 'string' || !safeEqual(header, p.csrfToken))
      throw new AppError('forbidden', 'CSRF token missing or invalid');
  }
  return p;
}

/**
 * Per caller, never per organisation: this runs before authentication, so a key a stranger can
 * name (the organisation id in the path) would let them spend someone else's budget. The
 * per-organisation invitation cap is counted inside the transaction instead (employerCreateInvitation).
 */
function rateKey(req: FastifyRequest): string {
  const p = req.employerPrincipal;
  return p ? `e:${p.employerUserId}` : `ea:${req.client.ip}`;
}

function register(
  app: FastifyInstance,
  contract: RouteContract,
  handler: (req: FastifyRequest) => Promise<unknown>,
): void {
  assertEmployerContract(contract);
  const seen = registered.get(app) ?? new Set<string>();
  registered.set(app, seen);
  const key = `${contract.method} ${contract.path}`;
  if (seen.has(contract.id) || seen.has(key))
    throw new EmployerRouteError(contract.id, 'duplicate route id or method+path');
  seen.add(contract.id).add(key);
  const rate = contract.rateLimit ?? 'default';
  app.route({
    method: contract.method,
    url: contract.path,
    bodyLimit: contract.bodyLimitBytes ?? DEFAULT_BODY_LIMIT_BYTES,
    config: {
      autopilotContract: contract,
      rateLimit: rate === 'none' ? false : { ...RATE_LIMITS[rate], keyGenerator: rateKey },
    },
    handler,
  });
}

/**
 * The two probes (part 5), the only routes outside a contract: fixed paths, GET, no body, no
 * principal and no rate limit (the load balancer and ECS call them every few seconds). They answer
 * `{ ok }` and never say why.
 */
export function defineEmployerProbe(
  app: FastifyInstance,
  path: '/healthz' | '/readyz',
  ready: () => Promise<boolean>,
): void {
  app.route({
    method: 'GET',
    url: path,
    config: { rateLimit: false },
    handler: async (_req, reply) => {
      const ok = await ready();
      return reply
        .code(ok ? 200 : 503)
        .header('cache-control', 'no-store')
        .send({ ok });
    },
  });
}

/** Sign-in, callback and sign-out (part 2b): validated and authenticated, but no transaction. */
export function defineEmployerAuthRoute<const C extends RouteContract>(
  app: FastifyInstance,
  contract: C,
  impl: EmployerAuthRouteImpl<C>,
): void {
  if (!contract.path.startsWith(AUTH_PREFIX))
    throw new EmployerRouteError(contract.id, `auth routes live under ${AUTH_PREFIX}`);
  register(app, contract, async (req) => {
    const principal = authn(contract, req);
    const query = parse(contract.query, req.query);
    const ua = req.headers['user-agent'];
    const result = await impl.handler({
      query,
      principal,
      cookies: parseCookies(req.headers.cookie),
      client: {
        ip: req.client.ip ?? '',
        userAgent: typeof ua === 'string' ? ua.slice(0, 256) : '',
      },
      setCookie: (c: SetCookie) => {
        req.pendingCookies.push(c);
      },
      traceId: req.id,
    } as unknown as EmployerAuthContext<C>);
    return contract.response.parse(result);
  });
}

/** The kind check (T-835 3.1): another kind gets the plain 403, which does not name the reason. */
async function orgKindOrRefuse(tx: Tx, allowed: readonly string[]): Promise<void> {
  try {
    await requireOrgKind(tx, allowed);
  } catch (err) {
    if (err instanceof OrgKindError) throw new AppError('forbidden', 'Not allowed');
    throw err;
  }
}

/** The live status check, in the request's own transaction (build condition 6 on #744). */
async function verifiedOrgOrRefuse(tx: Tx): Promise<void> {
  try {
    await requireVerifiedOrg(tx);
  } catch (err) {
    if (err instanceof OrgUnverifiedError)
      throw new AppError('org_unverified', 'This organisation is not verified');
    throw err;
  }
}

export function defineEmployerRoute<const C extends RouteContract>(
  app: FastifyInstance,
  deps: EmployerDeps,
  contract: C,
  impl: EmployerRouteImpl<C>,
): void {
  if (contract.path.startsWith(AUTH_PREFIX))
    throw new EmployerRouteError(contract.id, 'auth routes use defineEmployerAuthRoute');
  const { auth } = contract;

  const run = async (req: FastifyRequest) => {
    const principal = authn(contract, req);
    const params = parse(contract.params, req.params);
    const body = parse(contract.body, contract.body ? (req.body ?? undefined) : undefined);
    if (principal === null) throw new AppError('not_found', 'Not found'); // no public handler yet
    const orgId =
      auth.kind === 'org_member' ? (params as Record<string, string>)['orgId'] : undefined;
    try {
      const result = await deps.data.withEmployerTx(
        { employerUserId: principal.employerUserId, ...(orgId ? { orgId } : {}) },
        async (tx, role) => {
          if (auth.kind === 'org_member' && (role === null || !auth.roles.includes(role)))
            throw new AppError('forbidden', 'Not allowed');
          if (contract.requiresOrgKind !== undefined)
            await orgKindOrRefuse(tx, contract.requiresOrgKind);
          if (contract.requiresVerifiedOrg === true) await verifiedOrgOrRefuse(tx);
          return impl.handler({
            params,
            body,
            principal,
            tx,
            role,
            traceId: req.id,
          } as EmployerContext<C>);
        },
      );
      return contract.response.parse(result);
    } catch (err) {
      // Missing and foreign organisations are indistinguishable (D5).
      if (err instanceof NotOrgMemberError) throw new AppError('not_found', 'Not found');
      throw err;
    }
  };

  register(app, contract, run);
}
