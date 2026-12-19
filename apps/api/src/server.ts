import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';
import type { AppDeps } from './deps';

export const DRAIN_MS = 25_000;

export interface Started {
  readonly app: FastifyInstance;
  /** Drain (readyz 503), close the server, then release resources. Idempotent. */
  stop(drainMs?: number): Promise<void>;
}

/**
 * Builds the app from composed dependencies and listens on HOST:PORT. On SIGTERM readyz turns 503
 * so the load balancer stops sending traffic, and the server closes after DRAIN_MS.
 */
export async function start(
  deps: AppDeps,
  opts: { onClose?: () => Promise<void>; drainMs?: number } = {},
): Promise<Started> {
  const app = await buildApp(deps);
  let stopping: Promise<void> | undefined;
  const stop = (drainMs = opts.drainMs ?? DRAIN_MS) => {
    stopping ??= (async () => {
      app.autopilot.draining = true;
      await new Promise((r) => setTimeout(r, drainMs));
      await app.close();
      await opts.onClose?.();
    })();
    return stopping;
  };
  const onSigterm = () => {
    void stop().then(() => process.exit(0));
  };
  process.once('SIGTERM', onSigterm);
  app.addHook('onClose', (_i, done) => {
    process.off('SIGTERM', onSigterm);
    done();
  });
  await app.listen({ host: deps.config.HOST, port: deps.config.PORT });
  return { app, stop };
}
