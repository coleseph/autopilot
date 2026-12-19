/**
 * API process entry (T-701). `node apps/api/dist/main.js` (bundled) or `tsx apps/api/src/main.ts`.
 *
 * Order: validate the environment (exit 78 naming only the bad variables), compose the services,
 * then listen. Nothing touches the network before the config is valid.
 */
import { pathToFileURL } from 'node:url';
import { installEgressGuard, type InstalledEgressGuard } from '@autopilot/ats-core/egress';
import { ConfigError } from '@autopilot/config';
import { composeApi, CompositionError, type ComposedApi } from './compose.js';
import { loadBootConfig } from './config.js';
import { start, type Started } from './server.js';

/** sysexits EX_CONFIG: the orchestrator should not restart-loop on it. */
export const EXIT_CONFIG = 78;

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
  return [
    'autopilot-api: invalid configuration',
    ...err.issues.map((i) => `  ${i.path} ${i.message}`),
  ].join('\n');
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
  const started = await start(composed.deps, {
    onClose: async () => {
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
