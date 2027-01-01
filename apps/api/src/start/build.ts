import { START_NOTICE } from '@autopilot/contracts';
import { anySwitchOn, auditEvents, type DataAccessHandle } from '@autopilot/db';
import { createGuestNotice, type KvStore } from '@autopilot/kv';
import { currentOrigin } from '@autopilot/observability';
import type { Logger } from '../deps';
import { createStartMeter, type StartLimits } from './meter';
import type { StartSearch } from './search';
import { createStartService } from './service';
import { createGuestSessions } from './session';
import type { StartService } from './types';

const SWITCH_CACHE_MS = 15_000;

/** The `start_chat` switch, read at most every 15 s. A read that fails is "closed" and is tried again. */
export function createOpenSwitch(
  load: () => Promise<boolean>,
  now: () => number = Date.now,
): () => Promise<boolean> {
  let seen: { readonly open: boolean; readonly at: number } | null = null;
  return async () => {
    if (seen !== null && now() - seen.at < SWITCH_CACHE_MS) return seen.open;
    try {
      seen = { open: await load(), at: now() };
      return seen.open;
    } catch {
      return false;
    }
  };
}

/** The start page's service over the shared store and Postgres (T-863). */
export function buildStart(deps: {
  readonly data: DataAccessHandle;
  readonly kv: KvStore;
  readonly limits: StartLimits;
  readonly logger: Logger;
  /** T-865 wires it. */
  readonly search?: StartSearch;
}): StartService {
  const { data, kv, limits, logger, search = null } = deps;
  return createStartService({
    isOpen: createOpenSwitch(() => data.withGlobalReadTx((tx) => anySwitchOn(tx, ['start_chat']))),
    sessions: createGuestSessions({
      kv,
      data,
      notice: createGuestNotice({ kv, version: START_NOTICE.version }),
    }),
    meter: createStartMeter(kv, limits),
    search,
    // Says that it happened. Who, from where and what they had said is in no row.
    auditCleared: () => {
      const trace = currentOrigin();
      return data.withSystemTx(
        { scope: 'audit_auth_anon', reason: 'guest.cleared', trace },
        async (tx) => {
          await tx.insert(auditEvents).values({
            actor: 'anonymous',
            action: 'guest.cleared',
            reason: 'visitor_request',
            traceId: trace.traceId,
          });
        },
      );
    },
    logger,
  });
}
