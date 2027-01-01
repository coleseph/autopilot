/**
 * The start page for visitors without an account (T-863 D9, D11). What they said is in a sealed row that
 * only their cookie opens. A log line here carries a code, never the visitor's id, a fact or the text of
 * an error: a database error can quote its parameters.
 */
import {
  AppError,
  FACT_KEYS,
  START_NOTICE,
  type FactKey,
  type StartAnswer,
  type StartFactsInput,
  type StartFactValues,
  type StartState,
} from '@autopilot/contracts';
import { declineWidening, EMPTY_START_STATE, removeFact, setFact, skipFact } from '@autopilot/core';
import { errorClassOf } from '@autopilot/observability';
import type { Logger } from '../deps';
import type { StartMeter } from './meter';
import type { StartSearch } from './search';
import { createCounter, NOT_COUNTED, type Tail } from './counter';
import { startConflict, type Guest, type GuestSessions } from './session';
import type { StartCookie, StartService } from './types';

export interface StartDeps {
  /** The `start_chat` switch. False, or unreadable, and every route here is a 404. */
  readonly isOpen: () => Promise<boolean>;
  readonly sessions: GuestSessions;
  readonly meter: StartMeter;
  /** Null until T-865 is wired: every count then answers `unavailable`, and nothing is charged. */
  readonly search: StartSearch | null;
  readonly auditCleared: () => Promise<void>;
  readonly logger: Logger;
}

function applyChanges(state: StartState, input: StartFactsInput): StartState {
  let next = input.remove.reduce(removeFact, state);
  next = input.skip.reduce(skipFact, next);
  next = input.decline.reduce(declineWidening, next);
  for (const key of FACT_KEYS) next = tapped(next, key, input.set);
  return next;
}

function tapped(state: StartState, key: FactKey, set: StartFactValues): StartState {
  const value = set[key];
  if (value === undefined) return state;
  // The value and the key come from the same field of a parsed body, which the types cannot say.
  const fact = { value, origin: 'tapped', confirmed: true } as StartState['facts'][FactKey];
  return fact === undefined ? state : setFact(state, key, fact);
}

// `rulesOnly` is true for everybody until T-866 gives a visitor's message to a model.
const answer = (state: StartState, tail: Tail): StartAnswer => ({
  state,
  ...tail,
  rulesOnly: true,
});

const changesNothing = (input: StartFactsInput): boolean =>
  input.remove.length + input.skip.length + input.decline.length === 0 &&
  Object.values(input.set).every((v) => v === undefined);

export function createStartService(deps: StartDeps): StartService {
  const { sessions, logger } = deps;

  const failed = (step: 'store' | 'count' | 'jobs' | 'clear' | 'audit', err?: unknown) => {
    logger.warn(
      { event: 'start.step_failed', step, error: errorClassOf(err) },
      'start step failed',
    );
  };

  const recount = createCounter({ meter: deps.meter, search: deps.search, failed });

  /** Runs one request: 404 when closed, and no foreign error leaves with its text. */
  const guarded = async (run: () => Promise<StartAnswer>): Promise<StartAnswer> => {
    if (!(await deps.isOpen())) throw new AppError('not_found', 'Not found');
    try {
      return await run();
    } catch (err) {
      if (err instanceof AppError) throw err;
      failed('store', err);
      throw new AppError('unavailable', 'Service unavailable');
    }
  };

  const read = async (guest: Guest, cookie: StartCookie): Promise<StartState> => {
    const { state, renew } = await sessions.read(guest);
    if (renew) cookie.send(guest.token);
    return state;
  };

  return {
    get: (caller, cookie) =>
      guarded(async () => {
        const guest = await sessions.find(caller.token);
        return answer(guest ? await read(guest, cookie) : EMPTY_START_STATE, NOT_COUNTED);
      }),

    change: (caller, cookie, input) =>
      guarded(async () => {
        if (input.noticeVersion !== START_NOTICE.version) throw startConflict('notice_outdated');
        const from = await sessions.find(caller.token);
        if (changesNothing(input)) {
          if (!from) return answer(EMPTY_START_STATE, NOT_COUNTED);
          const state = await read(from, cookie);
          return answer(state, await recount({ id: from.id, address: caller.address }, state));
        }
        const { guest, state } = await sessions.write(from, input.noticeVersion, (s) =>
          applyChanges(s, input),
        );
        cookie.send(guest.token);
        return answer(state, await recount({ id: guest.id, address: caller.address }, state));
      }),

    clear: (caller, cookie) =>
      guarded(async () => {
        const guest = await sessions.find(caller.token);
        if (guest) {
          if (!(await sessions.drop(guest))) failed('clear');
          await deps.auditCleared().catch((err: unknown) => {
            failed('audit', err);
          });
        }
        cookie.clear();
        return answer(EMPTY_START_STATE, NOT_COUNTED);
      }),
  };
}
