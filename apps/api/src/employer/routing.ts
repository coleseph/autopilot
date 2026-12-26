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
import { EMPLOYER_PUBLIC_PATHS } from '@autopilot/contracts/employer';
import { NotOrgMemberError, type Tx } from '@autopilot/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { safeEqual } from '../auth/cookies';
import { zodIssues } from '../plugins/error-handler';
import { RATE_LIMITS } from '../routing/defineRoute';
import type { EmployerDeps, EmployerPrincipal } from './types';

export class EmployerRouteError extends Error {
  constructor(contractId: string, reason: string) {
    super(`Employer route ${contractId} cannot be registered: ${reason}`);
    this.name = 'EmployerRouteError';
  }
}

type Shape<S> = S extends z.ZodType ? z.output<S> : undefined;
export interface EmployerContext<C extends RouteContract> {
  readonly params: Shape<C['params']>;
  readonly body: Shape<C['body']>;
  readonly principal: EmployerPrincipal;
  readonly tx: Tx;
  /** The caller's role in the route's organisation; null on routes with no organisation. */
  readonly role: OrgRole | null;
  readonly traceId: string;
}

export interface EmployerRouteImpl<C extends RouteContract> {
  handler: (ctx: EmployerContext<C>) => Promise<z.input<C['response']>>;
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
const isStrict = (s: z.ZodObject) => s.def.catchall?._zod.def.type === 'never';
const registered = new WeakMap<FastifyInstance, Set<string>>();

function publicPathAllowed(path: string): boolean {
  return EMPLOYER_PUBLIC_PATHS.some((p) =>
    p.endsWith('/*') ? path.startsWith(p.slice(0, -1)) : path === p,
  );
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
  if (auth.kind === 'system') fail('system routes are not served by the employer process');
  if (auth.kind === 'public' && !publicPathAllowed(contract.path))
    fail(`public route outside the employer allowlist: ${contract.path}`);
  if (!contract.path.startsWith('/v1/employer/') && auth.kind !== 'public')
    fail('employer routes live under /v1/employer/');
  if (auth.kind === 'org_member' && !contract.params?.shape['orgId'])
    fail('an org_member route takes the organisation as the orgId path parameter');
  if (contract.stepUp) fail('employer step-up is not built yet (design O3)');
  if (contract.externalIo) fail('employer routes run inside their transaction');
  if (contract.query) fail('employer routes take no query (none needs one yet)');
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

function rateKey(req: FastifyRequest): string {
  const params = req.params as Record<string, unknown> | undefined;
  const contract = req.routeOptions.config.autopilotContract;
  // Invitations are limited per organisation (D12); everything else per employer user or address.
  if (contract?.rateLimit === 'employer_invite' && typeof params?.['orgId'] === 'string')
    return `eo:${params['orgId']}`;
  const p = req.employerPrincipal;
  return p ? `e:${p.employerUserId}` : `ea:${req.client.ip}`;
}

export function defineEmployerRoute<const C extends RouteContract>(
  app: FastifyInstance,
  deps: EmployerDeps,
  contract: C,
  impl: EmployerRouteImpl<C>,
): void {
  assertEmployerContract(contract);
  const seen = registered.get(app) ?? new Set<string>();
  registered.set(app, seen);
  const key = `${contract.method} ${contract.path}`;
  if (seen.has(contract.id) || seen.has(key))
    throw new EmployerRouteError(contract.id, 'duplicate route id or method+path');
  seen.add(contract.id).add(key);
  const rate = contract.rateLimit ?? 'default';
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

  app.route({
    method: contract.method,
    url: contract.path,
    bodyLimit: contract.bodyLimitBytes ?? DEFAULT_BODY_LIMIT_BYTES,
    config: {
      autopilotContract: contract,
      rateLimit: rate === 'none' ? false : { ...RATE_LIMITS[rate], keyGenerator: rateKey },
    },
    handler: run,
  });
}
