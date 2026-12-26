/**
 * Worker composition root (T-701 part 1b). Turns a validated WorkerBootConfig into the role's
 * WorkerWiring. `build` runs inside `startWorker`, after workflow registration is restricted to the
 * role, so a builder that defines another role's workflow fails the boot.
 */
import type { Logger } from '@autopilot/observability';
import type { WorkerRole } from '../workflows/roles.js';
import {
  localOnly,
  WorkerCompositionError,
  workerContext,
  type WorkerClients,
  type WorkerCtx,
} from './boot-context.js';
import { buildCrawlRole } from './boot-crawl.js';
import { buildGeneral } from './boot-general.js';
import { buildGmailRole } from './boot-gmail.js';
import { buildPrivacy } from './boot-privacy.js';
import { disabledJobNames, type WorkerWiring } from './compose.js';
import type { WorkerBootConfig } from './config.js';

export interface ComposedWorker {
  readonly log: Logger;
  /** Called by startWorker with the role it read from WORKER_ROLE. */
  build(role: WorkerRole): WorkerWiring;
  ping(): Promise<void>;
  /** Stand-ins in use (dev/test only), for the boot log line. */
  readonly fallbacks: readonly string[];
  /** What this process leaves unhandled because it is not configured, for the boot log line. */
  readonly disabled: readonly string[];
  close(): Promise<void>;
}

export function composeWorker(cfg: WorkerBootConfig, clients: WorkerClients = {}): ComposedWorker {
  const ctx: WorkerCtx = workerContext(cfg, cfg.WORKER_ROLE, clients);
  return {
    log: ctx.log,
    build(role) {
      if (role !== cfg.WORKER_ROLE)
        throw new WorkerCompositionError('role does not match the config');
      const wiring =
        role === 'privacy'
          ? buildPrivacy(ctx)
          : role === 'gmail'
            ? buildGmailRole(ctx)
            : role === 'crawl'
              ? buildCrawlRole(ctx)
              : buildGeneral(ctx);
      for (const what of ctx.disabled)
        ctx.log.warn('worker integration not configured', { component: what, outcome: 'off' });
      const scale = cfg.SCHEDULE_SCALE;
      if (scale !== undefined) localOnly(ctx, 'scaled schedule periods', 'schedule-scale');
      return {
        ...wiring,
        disabledJobs: disabledJobNames(ctx.disabled),
        ...(scale === undefined ? {} : { scheduleScale: scale }),
      };
    },
    ping: () => ctx.data.ping(),
    fallbacks: ctx.fallbacks,
    disabled: ctx.disabled,
    close: async () => {
      await ctx.data.close();
      await Promise.allSettled(ctx.closers.map((c) => c()));
    },
  };
}
