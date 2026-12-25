/**
 * Admin process entry (T-701 part 1c): `node apps/admin/dist/main.js`.
 *
 * 1. Validate the whole environment; a bad variable prints its name (never a value) and exits 78.
 * 2. Install the egress guard before any client exists (no-op in prod, where infra enforces it).
 * 3. Start the console; SIGTERM or SIGINT drains and exits with the stop's code; a crash drains too.
 */
import { installEgressGuard, type InstalledEgressGuard } from '@autopilot/ats-core/egress';
import { ConfigError, EXIT_CONFIG, formatConfigError } from '@autopilot/config';
import { installCrashHandlers } from '@autopilot/observability';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { start, type AdminStartOptions, type StartedAdmin } from './server.js';

import { initTracing } from '@autopilot/observability';
const WORKOS = 'api.workos.com';
const FIDO_METADATA = 'mds3.fidoalliance.org';
/** Hosts the admin may reach besides loopback: WorkOS, the FIDO metadata service, AWS. */
export const ADMIN_EGRESS_HOSTS = [WORKOS, FIDO_METADATA, '*.amazonaws.com'];

export interface RunningAdmin extends StartedAdmin {
  readonly egress: InstalledEgressGuard;
}

export async function main(
  env: Record<string, string | undefined> = process.env,
  opts: Pick<AdminStartOptions, 'fido'> = {},
): Promise<RunningAdmin | null> {
  let config;
  try {
    config = loadConfig(env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    process.stderr.write(`${formatConfigError('autopilot-admin', err)}\n`);
    process.exitCode = EXIT_CONFIG;
    return null;
  }
  const egress = installEgressGuard({ extraAllowedHosts: ADMIN_EGRESS_HOSTS });
  const tracing = initTracing({ service: 'admin' });
  try {
    const started = await start(config, {
      ...opts,
      onClose: async () => {
        egress.uninstall();
        await tracing.shutdown().catch(() => undefined);
      },
    });
    return { ...started, egress };
  } catch (err) {
    egress.uninstall();
    await tracing.shutdown().catch(() => undefined);
    throw err;
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main()
    .then((running) => {
      if (running === null) return;
      const onSignal = () => {
        running.stop().then(
          (code) => process.exit(code),
          () => process.exit(1),
        );
      };
      process.once('SIGTERM', onSignal);
      process.once('SIGINT', onSignal);
      installCrashHandlers({
        report: ({ kind, errorClass }) => {
          process.stderr.write(`autopilot-admin: fatal ${kind} (${errorClass})\n`);
        },
        drain: async () => {
          await running.stop();
        },
        ceilingMs: 25_000,
      });
    })
    .catch((err: unknown) => {
      // After a valid config: the error class only (a driver or SDK message can quote values).
      process.stderr.write(
        `autopilot-admin: startup failed (${err instanceof Error ? err.name : 'unknown'})\n`,
      );
      process.exit(1);
    });
}
