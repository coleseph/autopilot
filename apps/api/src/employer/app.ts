/**
 * The employer API (T-965 D6): a second Fastify app from the same code, built by
 * server-employer.ts. It registers only the employer route table, resolves only employer
 * principals, and talks to the database only through withEmployerTx on the employer login.
 * buildEmployerApp refuses to start with a route table that holds any candidate route, and the
 * candidate defineRoute refuses every employer policy, so neither process can serve the other's
 * audience.
 */
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { AppError, type RouteContract } from '@autopilot/contracts';
import { employerRoutes } from '@autopilot/contracts/employer';
import { startRequestTrace } from '@autopilot/observability';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { serializeCookie, type SetCookie } from '../auth/cookies';
import { classify, isSecurityCode, send } from '../plugins/error-handler';
import { genRequestId } from '../plugins/request-id';
import { resolveClient, type ClientInfo } from '../routing/client';
import { kvRateLimitStore } from '../routing/rate-limit-store';
import { assertEmployerContract } from './routing';
import { registerEmployerRoutes } from './routes';
import { defineEmployerProbe } from './routing';
import type { EmployerDeps } from './types';

export interface EmployerBuildOptions {
  /** The route table to serve; tests pass a mixed one to see the start check refuse it. */
  readonly routes?: Readonly<Record<string, RouteContract>>;
  /** Handlers for routes of a test table that the real table has none for. */
  readonly handlers?: Parameters<typeof registerEmployerRoutes>[3];
}

/** The start check (D6): every route in the table is an employer route. Throws on the first other. */
function assertEmployerRouteTable(routes: Readonly<Record<string, RouteContract>>): void {
  for (const c of Object.values(routes)) assertEmployerContract(c);
}

function registerErrors(app: FastifyInstance, deps: EmployerDeps): void {
  app.setErrorHandler((err: FastifyError, req, reply) => {
    const denied = (code: string) => {
      deps.logger.warn(
        {
          event: 'authz.denied',
          process: 'employer',
          code,
          traceId: req.id,
          method: req.method,
          route: req.routeOptions.url ?? 'unmatched',
        },
        'request denied',
      );
    };
    if (err instanceof AppError) {
      if (isSecurityCode(err.code)) denied(err.code);
      return send(reply, req.id, err.code, err.message, err.details);
    }
    const known = classify(err);
    if (known) {
      if (isSecurityCode(known.code)) denied(known.code);
      return send(reply, req.id, known.code, known.message);
    }
    deps.logger.error({ traceId: req.id, err }, 'unhandled error');
    return send(reply, req.id, 'internal', 'Internal error');
  });
  app.setNotFoundHandler((req, reply) => send(reply, req.id, 'not_found', 'Not found'));
}

function registerHeaders(app: FastifyInstance, deps: EmployerDeps): void {
  app.addHook('onSend', (req, reply, payload, done) => {
    void reply
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'strict-origin-when-cross-origin')
      .header('content-security-policy', "default-src 'none'; frame-ancestors 'none'")
      .header('cross-origin-resource-policy', 'same-site')
      .header('x-request-id', req.id)
      .removeHeader('x-powered-by');
    if (deps.hsts)
      void reply.header('strict-transport-security', 'max-age=63072000; includeSubDomains');
    const cookies = (req.pendingCookies as SetCookie[] | null) ?? [];
    if (cookies.length > 0)
      void reply.header(
        'set-cookie',
        cookies.map((c) => serializeCookie(c.name, c.value, c.options)),
      );
    done(null, payload);
  });
}

/** CORS for the employer web origin only (D1), the principal, then the shared rate limiter. */
async function registerAccess(app: FastifyInstance, deps: EmployerDeps): Promise<void> {
  // The employer web origin only (D1); credentials for it alone.
  const origin = new URL(deps.webOrigin).origin;
  await app.register(cors, {
    origin: (o, cb) => {
      cb(null, o === undefined || o === origin);
    },
    credentials: true,
    hook: 'onRequest',
  });
  // The caller's address and agent (T-802): the employer web app's signed assertion, verified with
  // the employer keys only; without a valid one, the trusted-proxy path. A bad one is logged.
  app.decorateRequest('client', null as unknown as ClientInfo);
  app.addHook('onRequest', (req, _reply, done) => {
    req.client = resolveClient(req, deps.clientAssertionKeys, deps.now(), (reason) => {
      deps.logger.warn({ event: 'client_assertion_rejected', reason, traceId: req.id }, 'refused');
    });
    done();
  });
  app.addHook('onRequest', async (req) => {
    req.pendingCookies = [];
    req.employerPrincipal = await deps.principals.resolve(req.headers, req.pendingCookies, {
      traceId: req.id,
    });
  });
  await app.register(rateLimit, {
    global: false,
    hook: 'onRequest',
    store: kvRateLimitStore(deps.kv, {
      now: deps.now,
      onStoreError: (failClosed) => {
        deps.logger.warn({ event: 'kv.unavailable', failClosed }, 'rate limit store unavailable');
      },
    }),
  });
}

export async function buildEmployerApp(
  deps: EmployerDeps,
  opts: EmployerBuildOptions = {},
): Promise<FastifyInstance> {
  const routes = opts.routes ?? employerRoutes;
  assertEmployerRouteTable(routes);
  const app = Fastify({
    logger: false,
    trustProxy: (_addr: string, hop: number) => hop < deps.trustProxyHops,
    bodyLimit: 64 * 1024,
    onProtoPoisoning: 'error',
    onConstructorPoisoning: 'error',
    connectionTimeout: 10_000,
    requestTimeout: 30_000,
    requestIdHeader: false,
    genReqId: (req) => genRequestId(req.headers),
    routerOptions: { ignoreTrailingSlash: false, caseSensitive: true },
  });
  app.decorateRequest('employerPrincipal', null);
  app.decorateRequest('principal', null);
  app.decorateRequest('requestTrace', null);
  app.decorateRequest('pendingCookies', null as unknown as SetCookie[]);
  app.removeContentTypeParser('text/plain');
  app.addHook('onRequest', (req, _reply, done) => {
    const t = startRequestTrace({ traceId: req.id, name: 'employer.request' });
    req.requestTrace = t;
    t.enter(done);
  });
  app.addHook('onResponse', (req, reply, done) => {
    req.requestTrace?.end(reply.statusCode >= 500);
    done();
  });
  registerHeaders(app, deps);
  registerErrors(app, deps);
  await registerAccess(app, deps);
  registerEmployerRoutes(app, deps, routes, opts.handlers);
  registerHealth(app, deps);
  return app;
}

/**
 * The container and load balancer probes (part 5, EMPLOYER_PUBLIC_PATHS): `/healthz` answers without
 * calling anything; `/readyz` is 503 while the database is unreachable. Neither says why.
 */
function registerHealth(app: FastifyInstance, deps: EmployerDeps): void {
  defineEmployerProbe(app, '/healthz', () => Promise.resolve(true));
  defineEmployerProbe(app, '/readyz', () =>
    deps.data.ping().then(
      () => true,
      () => false,
    ),
  );
}
