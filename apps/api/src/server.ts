import { buildApp } from './app';
import { loadConfig } from './config';
import type { AppDeps } from './deps';

const DRAIN_MS = 25_000;

/** Process entry. Real principal resolver and database arrive with T-103 and T-102. */
export async function start(deps: Omit<AppDeps, 'config'>): Promise<void> {
  const config = loadConfig();
  const app = await buildApp({ ...deps, config });
  const shutdown = () => {
    app.autopilot.draining = true; // readyz returns 503 so the load balancer stops sending traffic
    setTimeout(() => void app.close().then(() => process.exit(0)), DRAIN_MS).unref();
  };
  process.once('SIGTERM', shutdown);
  await app.listen({ host: config.HOST, port: config.PORT });
}
