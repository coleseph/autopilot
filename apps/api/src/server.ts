import { installCrashHandlers } from '@autopilot/observability';
import { buildApp } from './app';
import { loadConfig } from './config';
import type { AppDeps } from './deps';

/** The longest a shutdown waits for in-flight requests before the process exits anyway. */
export const DRAIN_CEILING_MS = 25_000;

/**
 * Graceful stop (T-710 e): readyz turns 503 so the load balancer stops sending traffic, then the
 * server closes as soon as its in-flight requests finish, with `ceilingMs` as the limit. The
 * returned promise resolves with the exit code; callers pass it to `process.exit`.
 */
export async function gracefulStop(
  app: { close(): Promise<unknown>; autopilot: { draining: boolean } },
  ceilingMs = DRAIN_CEILING_MS,
): Promise<number> {
  app.autopilot.draining = true;
  let timer: NodeJS.Timeout | undefined;
  const ceiling = new Promise<number>((resolve) => {
    timer = setTimeout(() => {
      resolve(1);
    }, ceilingMs);
    timer.unref();
  });
  const closed = app.close().then(
    () => 0,
    () => 1,
  );
  try {
    return await Promise.race([closed, ceiling]);
  } finally {
    clearTimeout(timer);
  }
}

/** Process entry. Real principal resolver and database arrive with T-103 and T-102. */
export async function start(deps: Omit<AppDeps, 'config'>): Promise<void> {
  const config = loadConfig();
  const app = await buildApp({ ...deps, config });
  const stop = () => {
    gracefulStop(app)
      .then((code) => {
        process.exit(code);
      })
      .catch(() => {
        process.exit(1);
      });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  // T-710 a: an unhandled rejection or uncaught exception is logged with its class, in-flight
  // requests get the same bounded drain, and the process exits non-zero.
  installCrashHandlers({
    report: ({ kind, errorClass, error }) => {
      app.autopilot.logger.error({ kind, errorClass, err: error }, 'fatal process error');
    },
    drain: async () => {
      await gracefulStop(app);
    },
    ceilingMs: DRAIN_CEILING_MS,
  });
  await app.listen({ host: config.HOST, port: config.PORT });
}
