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
import {
  declineWidening,
  EMPTY_START_STATE,
  removeFact,
  reply,
  setFact,
  skipFact,
} from '@autopilot/core';
import { errorClassOf } from '@autopilot/observability';
import type { Logger } from '../deps';
import type { StartMeter } from './meter';
import type { StartSearch } from './search';
import { createCounter, NOT_COUNTED } from './counter';
import { finisher } from './finish';
import type { StartWordsHolder } from './lexicon-load';
import type { MessageReader } from './read';
import { typedMessage } from './message';
import { startConflict, type Guest, type GuestSessions } from './session';
import type { StartCookie, StartService } from './types';

export interface StartDeps {
  /** The `start_chat` switch. False, or unreadable, and every route here is a 404. */
  readonly isOpen: () => Promise<boolean>;
  readonly sessions: GuestSessions;
  readonly meter: StartMeter;
  /** Null until T-865 is wired: every count then answers `unavailable`, and nothing is charged. */
  readonly search: StartSearch | null;
  /** The word lists of the reader. Without them a typed message answers 503; the form still works. */
  readonly words: StartWordsHolder;
  readonly reader: MessageReader;
  /** True when a model may read a visitor's words. Until it is wired every answer says rules only. */
  readonly modelOn: boolean;
  readonly auditCleared: () => Promise<void>;
  readonly logger: Logger;
}

function applyChanges(state: StartState, input: StartFactsInput): StartState {
  let next = input.remove.reduce(removeFact, state);
  next = input.skip.reduce(skipFact, next);
  next = input.decline.reduce(declineWidening, next);
  for (const key of FACT_KEYS) next = tapped(next, key, input.set);
  return payAnswered(next, input.payBasis);
}

/** "Base pay": the figure is saved as the lowest pay. "With commission": it is not used (T-867 AC 6). */
function payAnswered(state: StartState, answer: StartFactsInput['payBasis']): StartState {
  if (answer === undefined) return state;
  if (answer.basis === 'total') return skipFact(state, 'lowestPay');
  return setFact(state, 'lowestPay', { value: answer.pay, origin: 'tapped', confirmed: true });
}

function tapped(state: StartState, key: FactKey, set: StartFactValues): StartState {
  const value = set[key];
  if (value === undefined) return state;
  // The value and the key come from the same field of a parsed body, which the types cannot say.
  const fact = { value, origin: 'tapped', confirmed: true } as StartState['facts'][FactKey];
  return fact === undefined ? state : setFact(state, key, fact);
}

const changesNothing = (input: StartFactsInput): boolean =>
  input.payBasis === undefined &&
  input.remove.length + input.skip.length + input.decline.length === 0 &&
  Object.values(input.set).every((v) => v === undefined);

/** The visitor's state, moving their 24 hours; the cookie moves with it. */
async function readState(
  sessions: GuestSessions,
  guest: Guest,
  cookie: StartCookie,
): Promise<StartState> {
  const { state, renew } = await sessions.read(guest);
  if (renew) cookie.send(guest.token);
  return state;
}

/** Runs one request: 404 when closed, and no foreign error leaves with its text. */
async function guard(
  deps: Pick<StartDeps, 'isOpen'>,
  failed: (step: 'store', err?: unknown) => void,
  run: () => Promise<StartAnswer>,
): Promise<StartAnswer> {
  if (!(await deps.isOpen())) throw new AppError('not_found', 'Not found');
  try {
    return await run();
  } catch (err) {
    if (err instanceof AppError) throw err;
    failed('store', err);
    throw new AppError('unavailable', 'Service unavailable');
  }
}

export function createStartService(deps: StartDeps): StartService {
  const { sessions, logger } = deps;

  const failed = (step: 'store' | 'count' | 'jobs' | 'clear' | 'audit', err?: unknown) => {
    logger.warn(
      { event: 'start.step_failed', step, error: errorClassOf(err) },
      'start step failed',
    );
  };

  const finish = finisher({ sessions, words: deps.words, modelOn: deps.modelOn });

  const recount = createCounter({ meter: deps.meter, search: deps.search, failed });

  const guarded = (run: () => Promise<StartAnswer>) => guard(deps, failed, run);

  const read = (guest: Guest, cookie: StartCookie) => readState(sessions, guest, cookie);

  return {
    get: (caller, cookie) =>
      guarded(async () => {
        const guest = await sessions.find(caller.token);
        const state = guest ? await read(guest, cookie) : EMPTY_START_STATE;
        return finish(cookie, null, state, NOT_COUNTED, { noticeVersion: START_NOTICE.version });
      }),

    change: (caller, cookie, input) =>
      guarded(async () => {
        if (input.noticeVersion !== START_NOTICE.version) throw startConflict('notice_outdated');
        const from = await sessions.find(caller.token);
        if (changesNothing(input)) {
          const more = { noticeVersion: input.noticeVersion, shown: input.shown };
          if (!from) return finish(cookie, null, EMPTY_START_STATE, NOT_COUNTED, more);
          const state = await read(from, cookie);
          const tail = await recount({ id: from.id, address: caller.address }, state);
          return finish(cookie, from, state, tail, more);
        }
        const { guest, state } = await sessions.write(from, input.noticeVersion, (s) =>
          applyChanges(s, input),
        );
        cookie.send(guest.token);
        const tail = await recount({ id: guest.id, address: caller.address }, state);
        return finish(cookie, guest, state, tail, {
          noticeVersion: input.noticeVersion,
          shown: input.shown,
          before: input.payBasis?.basis === 'total' ? reply({ is: 'pay_total_unused' }) : [],
        });
      }),

    message: (caller, cookie, input) =>
      guarded(() => typedMessage({ ...deps, recount, read, finish }, caller, cookie, input)),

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
        const empty = await finish(cookie, null, EMPTY_START_STATE, NOT_COUNTED, {
          noticeVersion: START_NOTICE.version,
        });
        return { ...empty, lines: [...reply({ is: 'cleared' }), ...empty.lines] };
      }),
  };
}
