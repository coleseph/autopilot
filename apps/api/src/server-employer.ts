/**
 * The employer API process (T-965 D6): the second composition root of apps/api. It registers only
 * the employer route table, resolves only employer principals from `__Host-ape_*` cookies, signs in
 * with the employer WorkOS client, and connects as `autopilot_employer_login`. Nothing of the
 * candidate composition (compose.ts) is built here, so no candidate service, key or role exists
 * in this process. `tsx apps/api/src/server-employer.ts`.
 *
 * Order, as main.ts: validate the environment (exit 78 naming only the bad variables), compose,
 * then listen. Dev and test only until part 5 (see employer/config.ts).
 */
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ConfigError, EXIT_CONFIG, formatConfigError } from '@autopilot/config';
import { employerRoutes } from '@autopilot/contracts/employer';
import {
  createEmployerDataAccess,
  type EmployerDataAccess,
  type EmployerSignInInput,
} from '@autopilot/db';
import { MemoryKv } from '@autopilot/kv';
import { createLogger } from '@autopilot/observability';
import type { FastifyInstance } from 'fastify';
import { FakeProvider } from './auth/fake-provider.js';
import type { AuthProvider } from './auth/types.js';
import { WorkOsProvider } from './auth/workos.js';
import { buildEmployerApp } from './employer/app.js';
import { loadEmployerBootConfig, type EmployerBootConfig } from './employer/config.js';
import { deriveEmployerSecrets, employerPrincipals } from './employer/session.js';
import type { EmployerDeps, EmployerLogger } from './employer/types.js';

export interface ComposedEmployer {
  readonly deps: EmployerDeps;
  readonly data: EmployerDataAccess;
}

function employerProvider(cfg: EmployerBootConfig): AuthProvider {
  if (cfg.EMPLOYER_AUTH_PROVIDER === 'fake') return new FakeProvider();
  const { EMPLOYER_WORKOS_API_KEY, EMPLOYER_WORKOS_CLIENT_ID, EMPLOYER_WORKOS_COOKIE_PASSWORD } =
    cfg;
  // The config checks refuse a partial group; this is the type narrowing.
  if (!EMPLOYER_WORKOS_API_KEY || !EMPLOYER_WORKOS_CLIENT_ID || !EMPLOYER_WORKOS_COOKIE_PASSWORD)
    throw new Error('employer WorkOS settings are incomplete');
  return new WorkOsProvider({
    apiKey: EMPLOYER_WORKOS_API_KEY,
    clientId: EMPLOYER_WORKOS_CLIENT_ID,
    cookiePassword: EMPLOYER_WORKOS_COOKIE_PASSWORD,
  });
}

export function composeEmployer(cfg: EmployerBootConfig): ComposedEmployer {
  const logger = employerLogger(cfg);
  const data = createEmployerDataAccess({
    connectionString: cfg.DATABASE_URL,
    max: cfg.DB_POOL_MAX,
    applicationName: 'autopilot-api-employer',
    onIdleError: (code) => {
      logger.warn({ code: code ?? 'unknown' }, 'db idle client error');
    },
  });
  const now = () => Date.now();
  const auth = {
    provider: employerProvider(cfg),
    secrets: deriveEmployerSecrets(cfg.EMPLOYER_AUTH_KEY),
    redirectUri: new URL('/auth/callback', cfg.EMPLOYER_WEB_ORIGIN).href,
    signIn: (input: EmployerSignInInput) => data.signIn(input),
    now,
  };
  const deps: EmployerDeps = {
    principals: employerPrincipals(auth),
    auth,
    data,
    logger,
    webOrigin: cfg.EMPLOYER_WEB_ORIGIN,
    trustProxyHops: cfg.TRUST_PROXY_HOPS,
    hsts: false,
    randomBytes: (n) => randomBytes(n),
    // Dev and test only (config): one process, so a per-process store is the shared one.
    kv: new MemoryKv(now),
    now,
  };
  return { deps, data };
}

export async function mainEmployer(
  env: Record<string, string | undefined> = process.env,
): Promise<FastifyInstance | null> {
  let cfg;
  try {
    cfg = loadEmployerBootConfig(env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    process.stderr.write(`${formatConfigError('autopilot-api-employer', err)}\n`);
    process.exitCode = EXIT_CONFIG;
    return null;
  }
  const { deps, data } = composeEmployer(cfg);
  const app = await buildEmployerApp(deps, { routes: employerRoutes });
  app.addHook('onClose', () => data.close());
  await app.listen({ host: cfg.HOST, port: cfg.PORT });
  const onSignal = () => {
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
  return app;
}

/** The JSON logger takes the message first; the employer port passes fields first, as the API's. */
function employerLogger(cfg: EmployerBootConfig): EmployerLogger {
  const log = createLogger({
    // One log service for the API code; the employer process is told apart by its own log group (part 5).
    service: 'api',
    env: cfg.ENV,
    version: 'dev',
    level: cfg.LOG_LEVEL,
  }) as unknown as Record<'warn' | 'error', (msg: string, fields: object) => void>;
  return {
    warn: (obj, msg) => {
      log.warn(msg, obj);
    },
    error: (obj, msg) => {
      log.error(msg, obj);
    },
  };
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  mainEmployer().catch((err: unknown) => {
    process.stderr.write(
      `autopilot-api-employer: startup failed (${err instanceof Error ? err.name : 'unknown'})\n`,
    );
    process.exit(1);
  });
}
