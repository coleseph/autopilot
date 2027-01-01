import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { EXTERNAL_BEARER_PATHS } from '@autopilot/contracts';
import { bindRequestPrincipal, startRequestTrace } from '@autopilot/observability';
import { serializeCookie, type SetCookie } from './auth/cookies';
import type { AppDeps } from './deps';
import { registerErrorHandling } from './plugins/error-handler';
import { registerRequestMetrics } from './plugins/metrics';
import { parseQuery } from './plugins/query';
import { genRequestId } from './plugins/request-id';
import { registerSecurityHeaders } from './plugins/security';
import { sessionRef } from './auth/session-ref';
import { registerRoutes } from './routes/index';
import { registerClientResolution } from './routing/client';
import { kvRateLimitStore } from './routing/rate-limit-store';

export interface BuildOptions {
  /** Extra route modules (tests add fixtures here). */
  extraRoutes?: (app: FastifyInstance) => void;
}

/** Builds the API without listening, so tests and the server share one path (doc 06 section 1). */
export async function buildApp(deps: AppDeps, opts: BuildOptions = {}): Promise<FastifyInstance> {
  const { config } = deps;
  const app: FastifyInstance = Fastify({
    logger: false,
    // Trust exactly N hops (the ALB), never `true` (T-108 S4). A function: Fastify's numeric form does not honour hop counts.
    trustProxy: (_addr: string, hop: number) => hop < config.TRUST_PROXY_HOPS,
    bodyLimit: 64 * 1024,
    onProtoPoisoning: 'error',
    onConstructorPoisoning: 'error',
    connectionTimeout: 10_000,
    requestTimeout: 30_000,
    keepAliveTimeout: 72_000,
    requestIdHeader: false,
    genReqId: (req) => genRequestId(req.headers),
    routerOptions: {
      querystringParser: parseQuery,
      ignoreTrailingSlash: false,
      caseSensitive: true,
    },
  });
  app.decorate('autopilot', { ...deps, draining: false });
  app.decorateRequest('principal', null);
  app.decorateRequest('requestTrace', null);
  app.decorateRequest('pendingCookies', null as unknown as SetCookie[]); // set per request in onRequest
  app.removeContentTypeParser('text/plain'); // JSON bodies only: anything else is 415

  // Every route must come from defineRoute (carries the contract); OPTIONS is CORS-only.
  app.addHook('onRoute', (route) => {
    const contract = route.config?.autopilotContract;
    if (!contract && route.method !== 'OPTIONS') {
      throw new Error(
        `Route ${String(route.method)} ${route.url} was not registered through defineRoute`,
      );
    }
  });

  // T-805: the request's span, started before every other hook so each one (principal, rate limit,
  // handler, audit) runs inside it. Its trace id is `req.id`, which adopted a valid `traceparent`.
  app.addHook('onRequest', (req, _reply, done) => {
    const t = startRequestTrace({ traceId: req.id, name: 'request' });
    req.requestTrace = t;
    t.enter(done);
  });
  app.addHook('onResponse', (req, reply, done) => {
    req.requestTrace?.end(reply.statusCode >= 500);
    done();
  });
  app.addHook('onRequestAbort', (req, done) => {
    req.requestTrace?.end(true);
    done();
  });

  registerClientResolution(app, config.CLIENT_ASSERTION_KEYS ?? []);
  registerSecurityHeaders(app, config);
  registerErrorHandling(app);
  registerRequestMetrics(app);

  const webOrigin = new URL(config.WEB_ORIGIN).origin;
  const allowed = new Set([
    webOrigin,
    ...(config.EXTENSION_ORIGIN ? [config.EXTENSION_ORIGIN] : []),
  ]);
  await app.register(cors, {
    origin: (origin, cb) => {
      cb(null, origin === undefined || allowed.has(origin));
    },
    credentials: false, // set per request below for the web origin only
    hook: 'onRequest',
  });
  app.addHook('onSend', (req, reply, payload, done) => {
    if (req.headers.origin === webOrigin)
      void reply.header('access-control-allow-credentials', 'true');
    done(null, payload);
  });

  // Principal first so the rate limiter can key by user (T-103 supplies the real resolver).
  app.addHook('onRequest', async (req) => {
    req.pendingCookies = [];
    // Webhooks carry a third party's bearer token, verified by their handler, not a session. A guest
    // route (T-863) answers a signed-in person exactly as it answers anybody.
    if (
      req.routeOptions.config.autopilotContract?.auth.kind === 'guest' ||
      (EXTERNAL_BEARER_PATHS as readonly string[]).includes(req.routeOptions.url ?? '')
    ) {
      req.principal = null;
      return;
    }
    req.principal = await app.autopilot.principals.resolve(req.headers, req.pendingCookies, {
      traceId: req.id,
      onSideEffectError: (err) => {
        app.autopilot.logger.error({ traceId: req.id, err }, 'auth side effect failed');
      },
    });
    if (req.principal !== null) {
      bindRequestPrincipal({
        audience: req.principal.audience,
        sessionId: sessionRef(req.principal),
      });
    }
  });
  app.addHook('onSend', (req, reply, payload, done) => {
    const cookies = (req.pendingCookies as typeof req.pendingCookies | null) ?? [];
    if (cookies.length > 0) {
      void reply.header(
        'set-cookie',
        cookies.map((c) => serializeCookie(c.name, c.value, c.options)),
      );
    }
    done(null, payload);
  });
  // Windows live in the shared store, so a limit holds across every API task (T-709).
  await app.register(rateLimit, {
    global: false,
    hook: 'onRequest',
    store: kvRateLimitStore(deps.auth.kv, {
      now: deps.auth.now,
      onStoreError: (failClosed) => {
        deps.logger.warn({ event: 'kv.unavailable', failClosed }, 'rate limit store unavailable');
      },
    }),
  });

  registerRoutes(app);
  opts.extraRoutes?.(app);
  return app;
}
