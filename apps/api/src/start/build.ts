import { START_NOTICE } from '@autopilot/contracts';
import {
  anySwitchOn,
  auditEvents,
  loadStartLexiconRows,
  type DataAccessHandle,
} from '@autopilot/db';
import { createGuestNotice, type KvStore } from '@autopilot/kv';
import type { Gateway } from '@autopilot/llm-gateway';
import { currentOrigin, errorClassOf } from '@autopilot/observability';
import type { Gateway } from '@autopilot/llm-gateway';
import type { Logger } from '../deps';
import { createWordsHolder, type StartWordsHolder } from './lexicon-load';
import { createStartMeter, type StartLimits } from './meter';
import { createMessageReader, gatewayModel, type StartModel } from './read';
import type { StartSearch } from './search';
import { createStartService } from './service';
import type { ClaimServices } from './claim-store';
import { createGuestOfferService } from './offer';
import type { GuestOfferService } from './offer-types';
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

/** The switch and the visitors, as the start page and the offer after sign-in both see them. */
function visitors({ data, kv }: { readonly data: DataAccessHandle; readonly kv: KvStore }) {
  return {
    isOpen: createOpenSwitch(() => data.withGlobalReadTx((tx) => anySwitchOn(tx, ['start_chat']))),
    sessions: createGuestSessions({
      kv,
      data,
      notice: createGuestNotice({ kv, version: START_NOTICE.version }),
    }),
  };
}

/** What a visitor said, offered to the person who signs in (T-869). */
export function buildGuestOffer(deps: {
  readonly data: DataAccessHandle;
  readonly kv: KvStore;
  readonly markKey: string;
  readonly services: ClaimServices;
  readonly logger: Logger;
}): GuestOfferService {
  return createGuestOfferService({ ...deps, ...visitors(deps) });
}

/** The start page's service over the shared store and Postgres (T-863). */
export function buildStart(deps: {
  readonly data: DataAccessHandle;
  readonly kv: KvStore;
  readonly limits: StartLimits;
  readonly logger: Logger;
  /** The count: a port, or a function of the word lists (which it needs for similar titles). */
  readonly search?: StartSearch | ((words: StartWordsHolder) => StartSearch);
  /** The model that reads a visitor's words (T-866). Without it every message is read by rules. */
  readonly model?: StartModel;
  /** The gateway to make that model from: the same, for the composition root. */
  readonly gateway?: Pick<Gateway, 'run'>;
}): StartService {
  const { data, kv, limits, logger } = deps;
  const model = deps.model ?? (deps.gateway ? gatewayModel(deps.gateway) : null);
  const meter = createStartMeter(kv, limits);
  const failed = (event: string, err: unknown) => {
    logger.warn({ event, error: errorClassOf(err) }, 'start reader step failed');
  };
  const words = createWordsHolder({
    load: () => data.withGlobalReadTx((tx) => loadStartLexiconRows(tx)),
    failed: (err) => {
      failed('start.lexicon_failed', err);
    },
  });
  const search = typeof deps.search === 'function' ? deps.search(words) : (deps.search ?? null);
  return createStartService({
    ...visitors(deps),
    meter,
    words,
    reader: createMessageReader({
      model,
      meter,
      failed: (err) => {
        failed('start.model_failed', err);
      },
    }),
    modelOn: model !== null,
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
