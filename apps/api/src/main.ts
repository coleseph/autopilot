/**
 * API process entry (T-701). `node apps/api/dist/main.js` (bundled) or `tsx apps/api/src/main.ts`.
 *
 * Order: validate the environment (exit 78 naming only the bad variables), compose the services,
 * then listen. Nothing touches the network before the config is valid.
 */
import { pathToFileURL } from 'node:url';
import { installEgressGuard, type InstalledEgressGuard } from '@autopilot/ats-core/egress';
import { ConfigError, EXIT_CONFIG, formatConfigError as formatBootError } from '@autopilot/config';
import { initMetrics, initTracing } from '@autopilot/observability';
import { composeApi, CompositionError, type ComposedApi } from './compose.js';
import { loadBootConfig } from './config.js';
import { start, type Started } from './server.js';

export { EXIT_CONFIG };

/**
 * Hosts the API may reach outside prod (T-008 guard): identity, Google OAuth and Gmail, Stripe
 * and AWS. Real-employer and job-board hosts stay refused whatever is listed here.
 */
export const API_EGRESS_HOSTS: readonly string[] = [
  'api.workos.com',
  'oauth2.googleapis.com',
  'gmail.googleapis.com',
  'www.googleapis.com',
  'api.stripe.com',
  '*.amazonaws.com',
];

export interface RunningApi extends Started {
  readonly egress: InstalledEgressGuard;
  readonly switches: ComposedApi['switches'];
}

/** One line per bad variable: name and problem, never the value. */
export function formatConfigError(err: ConfigError): string {
  return formatBootError('autopilot-api', err);
}

export async function main(
  env: Record<string, string | undefined> = process.env,
): Promise<RunningApi | null> {
  let cfg;
  try {
    cfg = loadBootConfig(env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    process.stderr.write(`${formatConfigError(err)}\n`);
    process.exitCode = EXIT_CONFIG;
    return null;
  }
  // Before any client exists: every outbound call from here on goes through the guard.
  const egress = installEgressGuard({ extraAllowedHosts: API_EGRESS_HOSTS });
  const composed = composeApi(cfg);
  // The shared KV store must be up before the first request (T-810): fail the boot, not requests.
  await composed.ready;
  // T-718: per-route metrics go out as EMF lines; the last interval is flushed before exit.
  // T-805: real spans in every process, so every write can take its trace id from one. Spans are
  // exported only once a collector is configured (T-817); until then they are not sent anywhere.
  const tracing = initTracing({ service: 'api' });
  const meters = initMetrics({
    mode: cfg.METRICS_EXPORT ?? (cfg.ENV === 'staging' || cfg.ENV === 'prod' ? 'emf' : 'none'),
    service: 'api',
  });
  const started = await start(composed.deps, {
    onClose: async () => {
      await meters.forceFlush().catch(() => undefined);
      await meters.shutdown().catch(() => undefined);
      await tracing.shutdown().catch(() => undefined);
      await composed.close();
      egress.uninstall();
    },
  });
  composed.deps.logger.info(
    {
      env: cfg.ENV,
      egressGuard: egress.active,
      gmail: composed.integrations['gmail'],
      stripe: composed.integrations['stripe'],
      fallbacks: composed.fallbacks.join(','),
    },
    'api started',
  );
  return { ...started, egress, switches: composed.switches };
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((err: unknown) => {
    // After a valid config: print our own value-free messages, otherwise the error class only.
    const why =
      err instanceof CompositionError ? err.message : err instanceof Error ? err.name : 'unknown';
    process.stderr.write(`autopilot-api: startup failed (${why})\n`);
    process.exit(1);
  });
}
