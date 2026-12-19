import type { FastifyInstance } from 'fastify';
import { installCrashHandlers } from '@autopilot/observability';
import { buildApp } from './app';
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

export interface Started {
  readonly app: FastifyInstance;
  /** Graceful stop, then release resources (`onClose`). Idempotent; resolves with the exit code. */
  stop(ceilingMs?: number): Promise<number>;
}

/**
 * Builds the app from composed dependencies (T-701) and listens on HOST:PORT. SIGTERM and SIGINT
 * stop it gracefully and exit with the stop's code; a crash gets the same bounded drain (T-710).
 */
export async function start(
  deps: AppDeps,
  opts: { onClose?: () => Promise<void>; ceilingMs?: number } = {},
): Promise<Started> {
  const app = await buildApp(deps);
  let stopping: Promise<number> | undefined;
  const stop = (ceilingMs = opts.ceilingMs ?? DRAIN_CEILING_MS) => {
    stopping ??= (async () => {
      const code = await gracefulStop(app, ceilingMs);
      try {
        await opts.onClose?.();
        return code;
      } catch {
        return 1;
      }
    })();
    return stopping;
  };
  const onSignal = () => {
    stop()
      .then((code) => {
        process.exit(code);
      })
      .catch(() => {
        process.exit(1);
      });
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
  // T-710 a: an unhandled rejection or uncaught exception is logged with its class, in-flight
  // requests get the same bounded drain, and the process exits non-zero.
  const crash = installCrashHandlers({
    report: ({ kind, errorClass, error }) => {
      app.autopilot.logger.error({ kind, errorClass, err: error }, 'fatal process error');
    },
    drain: async () => {
      await stop();
    },
    ceilingMs: DRAIN_CEILING_MS,
  });
  app.addHook('onClose', (_i, done) => {
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
    crash();
    done();
  });
  await app.listen({ host: deps.config.HOST, port: deps.config.PORT });
  return { app, stop };
}
