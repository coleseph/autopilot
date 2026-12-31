/**
 * The employer worker's process entry (T-968 part 4c): `node apps/workers/dist/employer-main.js`, from the
 * workers image. It has no job engine and no scheduler, because its two database logins may not open their
 * tables: two loops, a health endpoint and a clean stop are all there is. Order, as main.ts: validate the
 * environment (exit 78 naming only the bad variables), guard egress, compose, then run.
 */
import { pathToFileURL } from 'node:url';
import { installEgressGuard } from '@autopilot/ats-core/egress';
import { ConfigError, EXIT_CONFIG, formatConfigError, isLocalEnv } from '@autopilot/config';
import {
  createLogger,
  initMetrics,
  initTracing,
  installCrashHandlers,
} from '@autopilot/observability';
import { rdapHosts } from './employer-verification/rdap.js';
import { composeEmployerWorker } from './employer-worker/compose.js';
import { loadEmployerWorkerConfig, type EmployerWorkerConfig } from './employer-worker/config.js';
import { employerLoop } from './employer-worker/loops.js';
import { startHealthServer } from './runtime/health.js';

const SERVICE = 'autopilot-employer-worker';
/** The longest a shutdown waits for the round that is running. */
const STOP_CEILING_MS = 25_000;
/**
 * Outside prod the process may reach these hosts and no claimed domain, so a test claim never contacts a
 * real company. In prod the network rules of the service decide.
 */
const EGRESS_HOSTS: readonly string[] = ['api.voyageai.com', '*.amazonaws.com', ...rdapHosts()];

export interface RunningEmployerWorker {
  readonly healthPort: number;
  /** Resolves when both loops have ended and everything is closed. Idempotent. */
  stop(): Promise<void>;
}

export async function startEmployerWorker(
  cfg: EmployerWorkerConfig,
): Promise<RunningEmployerWorker> {
  const log = createLogger({
    service: 'workers',
    env: cfg.ENV,
    version: cfg.SERVICE_VERSION,
    level: cfg.LOG_LEVEL,
  }).child({ component: 'role:employer' });
  const egress = installEgressGuard({ extraAllowedHosts: EGRESS_HOSTS });
  const tracing = initTracing({ service: 'workers' });
  const meters = initMetrics({
    mode: cfg.METRICS_EXPORT ?? (isLocalEnv(cfg.ENV) ? 'none' : 'emf'),
    service: 'workers',
  });
  const composed = composeEmployerWorker(cfg);
  const close = async () => {
    await meters.forceFlush().catch(() => undefined);
    await meters.shutdown().catch(() => undefined);
    await tracing.shutdown().catch(() => undefined);
    await composed.close();
    egress.uninstall();
  };
  const health = await startHealthServer({
    host: cfg.HEALTH_HOST,
    port: cfg.HEALTH_PORT,
    ping: () => composed.ping(),
  }).catch(async (err: unknown) => {
    await close();
    throw err;
  });
  const abort = new AbortController();
  const loops = Promise.all(composed.loops.map((l) => employerLoop(l, abort.signal, log)));
  health.state.ready = true;
  for (const { task } of composed.loops)
    log.info('employer worker started', { component: task, count: composed.loops.length });
  let stopping: Promise<void> | undefined;
  return {
    healthPort: health.port,
    stop: () =>
      (stopping ??= (async () => {
        health.state.stopping = true;
        abort.abort();
        await loops;
        await health.close();
        await close();
      })()),
  };
}

async function employerWorkerMain(
  env: Record<string, string | undefined> = process.env,
): Promise<RunningEmployerWorker | null> {
  let cfg;
  try {
    cfg = loadEmployerWorkerConfig(env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    process.stderr.write(`${formatConfigError(SERVICE, err)}\n`);
    process.exitCode = EXIT_CONFIG;
    return null;
  }
  return startEmployerWorker(cfg);
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  employerWorkerMain()
    .then((running) => {
      if (running === null) return;
      const stop = () => {
        setTimeout(() => process.exit(1), STOP_CEILING_MS).unref();
        running.stop().then(
          () => process.exit(0),
          () => process.exit(1),
        );
      };
      process.once('SIGTERM', stop);
      process.once('SIGINT', stop);
      installCrashHandlers({
        report: ({ kind, errorClass }) => {
          process.stderr.write(`${SERVICE}: fatal ${kind} (${errorClass})\n`);
        },
        drain: () => running.stop(),
        ceilingMs: STOP_CEILING_MS,
      });
    })
    .catch((err: unknown) => {
      // The class only: a driver error can quote the address it tried.
      process.stderr.write(
        `${SERVICE}: startup failed (${err instanceof Error ? err.name : 'unknown'})\n`,
      );
      process.exit(1);
    });
}
