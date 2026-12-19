import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  AppError,
  EXTENSION_VERSION_HEADER,
  EXTERNAL_BEARER_PATHS,
  extensionVersionAtLeast,
  UPGRADE_REQUIRED,
} from '@autopilot/contracts';
import { serializeCookie, type SetCookie } from './auth/cookies';
import type { AppDeps } from './deps';
import { registerErrorHandling } from './plugins/error-handler';
import { parseQuery } from './plugins/query';
import { genRequestId } from './plugins/request-id';
import { registerSecurityHeaders } from './plugins/security';
import { registerRoutes } from './routes/index';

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

  registerSecurityHeaders(app, config);
  registerErrorHandling(app);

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
    // Webhooks carry a third party's bearer token, verified by their handler, not a session.
    if ((EXTERNAL_BEARER_PATHS as readonly string[]).includes(req.routeOptions.url ?? '')) {
      req.principal = null;
      return;
    }
    req.principal = await app.autopilot.principals.resolve(req.headers, req.pendingCookies);
    enforceExtensionFloor(config.EXTENSION_MIN_VERSION, req);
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
  await app.register(rateLimit, { global: false, hook: 'onRequest' });

  registerRoutes(app);
  opts.extraRoutes?.(app);
  return app;
}

/** Paths the extension calls before it has a bearer token (pairing exchange and refresh). */
const EXTENSION_TOKEN_PATHS: readonly string[] = [
  '/v1/auth/extension/token',
  '/v1/auth/extension/refresh',
];

/**
 * T-510 CO-8: refuse an extension build below the configured floor. Applies to every request that
 * resolved to the extension audience and to the token routes; web requests are never affected.
 */
export function enforceExtensionFloor(
  min: string | undefined,
  req: {
    readonly principal: { readonly audience: string } | null;
    readonly headers: Record<string, string | string[] | undefined>;
    readonly routeOptions: { readonly url?: string | undefined };
  },
): void {
  if (min === undefined) return;
  const fromExtension =
    req.principal?.audience === 'extension' ||
    EXTENSION_TOKEN_PATHS.includes(req.routeOptions.url ?? '');
  if (!fromExtension) return;
  const raw = req.headers[EXTENSION_VERSION_HEADER];
  const version = typeof raw === 'string' ? raw : undefined;
  if (!extensionVersionAtLeast(version, min))
    throw new AppError('forbidden', 'This version of the extension is no longer supported', [
      { path: 'extension', code: UPGRADE_REQUIRED },
    ]);
}
