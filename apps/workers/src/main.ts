/**
 * Worker process entry (T-701 part 1b): `node apps/workers/dist/main.js` with WORKER_ROLE set.
 *
 * 1. Validate the whole environment; a bad variable prints its name (never a value) and exits 78.
 * 2. Install the egress guard before any client exists (no-op in prod, where infra enforces it).
 * 3. Compose the role's services and run the process (health, drain loop, scheduled jobs).
 * 4. SIGTERM or SIGINT drains and exits 0; a crash gets the same bounded drain and exits 1.
 */
import { ConfigError, EXIT_CONFIG, formatConfigError } from '@autopilot/config';
import { installEgressGuard } from '@autopilot/ats-core/egress';
import { initMetrics, initTracing, installCrashHandlers } from '@autopilot/observability';
import { FINDER_INDEX_HOSTS } from '@autopilot/sources';
import { pathToFileURL } from 'node:url';
import { TERMS_WATCH_HOSTS } from './terms-watch/targets.js';
import { composeWorker } from './runtime/compose-process.js';
import { WorkerCompositionError, type WorkerClients } from './runtime/boot-context.js';
import { rdapHosts } from './employer-verification/rdap.js';
import { loadWorkerConfig } from './runtime/config.js';
import { runWorkerProcess, type WorkerProcess } from './runtime/main.js';

/** Hosts a non-prod worker may reach besides loopback fixtures. Employer and board hosts never. */
export const WORKER_EGRESS_HOSTS = [
  'api.anthropic.com',
  'api.voyageai.com',
  'oauth2.googleapis.com',
  'gmail.googleapis.com',
  'api.stripe.com',
  // Privacy role: deletes the user at WorkOS on account deletion (T-701 1e).
  'api.workos.com',
  '*.amazonaws.com',
  // T-953: the terms pages the register names, and no other host (the watcher's fetcher checks too).
  ...TERMS_WATCH_HOSTS,
  // Employer verification (T-966 build condition 4): RDAP servers, by name, from the checked-in
  // bootstrap file. The claimed domain is only ever a path parameter on these hosts.
  ...rdapHosts(),
  // T-971 (build condition 4): the URL index the index finder asks, and no other finder host.
  ...FINDER_INDEX_HOSTS,
] as readonly string[];

/** The longest a shutdown waits for the current pass before the process exits anyway. */
export const STOP_CEILING_MS = 25_000;

export interface RunningWorkerProcess extends WorkerProcess {
  readonly fallbacks: readonly string[];
  readonly disabled: readonly string[];
}

export async function main(
  env: Record<string, string | undefined> = process.env,
  clients: WorkerClients = {},
): Promise<RunningWorkerProcess | null> {
  let cfg;
  try {
    cfg = loadWorkerConfig(env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    process.stderr.write(`${formatConfigError('autopilot-workers', err)}\n`);
    process.exitCode = EXIT_CONFIG;
    return null;
  }
  const egress = installEgressGuard({ extraAllowedHosts: WORKER_EGRESS_HOSTS });
  const composed = composeWorker(cfg, clients);
  // T-718: worker metrics go out as EMF lines; the last interval is flushed on stop.
  // T-805: real spans in every process, so every write can take its trace id from one. Spans are
  // exported only once a collector is configured (T-817); until then they are not sent anywhere.
  const tracing = initTracing({ service: 'workers' });
  const meters = initMetrics({
    mode: cfg.METRICS_EXPORT ?? (cfg.ENV === 'staging' || cfg.ENV === 'prod' ? 'emf' : 'none'),
    service: 'workers',
  });
  const running = await runWorkerProcess({
    env,
    build: (role) => composed.build(role),
    health: { host: cfg.HEALTH_HOST, port: cfg.HEALTH_PORT, ping: () => composed.ping() },
    log: composed.log,
    onClose: async () => {
      await meters.forceFlush().catch(() => undefined);
      await meters.shutdown();
      await tracing.shutdown().catch(() => undefined);
      await composed.close();
      egress.uninstall();
    },
  }).catch(async (err: unknown) => {
    await meters.shutdown();
    await composed.close();
    egress.uninstall();
    throw err;
  });
  for (const tag of composed.fallbacks)
    composed.log.warn('dev stand-in in use', { component: tag, outcome: 'fallback' });
  composed.log.info('workers started', {
    component: `role:${running.worker.role}`,
    count: running.worker.topics.length,
    status: egress.active ? 'egress-guarded' : 'egress-by-infra',
  });
  return { ...running, fallbacks: composed.fallbacks, disabled: composed.disabled };
}

function exitAfter(stop: () => Promise<void>, code: number): void {
  const ceiling = setTimeout(() => process.exit(1), STOP_CEILING_MS);
  ceiling.unref();
  stop().then(
    () => process.exit(code),
    () => process.exit(1),
  );
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main()
    .then((running) => {
      if (running === null) return;
      process.once('SIGTERM', () => {
        exitAfter(() => running.stop(), 0);
      });
      process.once('SIGINT', () => {
        exitAfter(() => running.stop(), 0);
      });
      installCrashHandlers({
        report: ({ kind, errorClass }) => {
          process.stderr.write(`autopilot-workers: fatal ${kind} (${errorClass})\n`);
        },
        drain: () => running.stop(),
        ceilingMs: STOP_CEILING_MS,
      });
    })
    .catch((err: unknown) => {
      // After a valid config: print our own value-free messages, otherwise the error class only.
      const why =
        err instanceof WorkerCompositionError
          ? err.message
          : err instanceof Error
            ? err.name
            : 'unknown';
      process.stderr.write(`autopilot-workers: startup failed (${why})\n`);
      process.exit(1);
    });
}
