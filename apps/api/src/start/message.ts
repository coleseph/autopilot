/**
 * One typed message, from the page to the answer (T-866 D1). The raw text goes no further than the
 * screen call below; after that only the screened text is read, by rules and, when D4 says so, by a
 * model that sees listed words. The write is one compare-and-set for the whole message, so two facts
 * from one message never land apart.
 */
import {
  AppError,
  START_NOTICE,
  type StartAnswer,
  type StartMessageInput,
  type StartPay,
  type StartShown,
  type StartState,
} from '@autopilot/contracts';
import { applyReadChanges, EMPTY_START_STATE, screenStartText } from '@autopilot/core';
import type { Tail } from './counter';
import { holdSalesPay } from './pay-basis';
import type { StartWordsHolder } from './lexicon-load';
import type { MeteredGuest } from './meter';
import type { MessageReader } from './read';
import { startConflict, type Guest, type GuestSessions } from './session';
import type { StartCookie } from './types';
import type { GuestCaller } from '../routing/guest';

export interface MessageDeps {
  readonly sessions: GuestSessions;
  readonly words: StartWordsHolder;
  readonly reader: MessageReader;
  readonly recount: (who: MeteredGuest, state: StartState) => Promise<Tail>;
  readonly read: (guest: Guest, cookie: StartCookie) => Promise<StartState>;
  readonly finish: (
    cookie: StartCookie,
    guest: Guest | null,
    state: StartState,
    tail: Tail,
    more: {
      noticeVersion: number;
      shown?: StartShown | undefined;
      choice: StartAnswer['choice'];
      rulesOnly: boolean;
      rulesOnlyNote: boolean;
      leftOut: 'cut' | 'unsure' | null;
      payCheck: StartPay | null;
    },
  ) => Promise<StartAnswer>;
}

export async function typedMessage(
  deps: MessageDeps,
  caller: GuestCaller,
  cookie: StartCookie,
  input: StartMessageInput,
): Promise<StartAnswer> {
  const { sessions } = deps;
  if (input.noticeVersion !== START_NOTICE.version) throw startConflict('notice_outdated');
  const words = await deps.words.get();
  if (words === null) throw new AppError('unavailable', 'Service unavailable');
  let guest = await sessions.find(caller.token);
  const state = guest ? await deps.read(guest, cookie) : EMPTY_START_STATE;
  // D1 step 1: the raw text goes no further than this call.
  const screened = screenStartText(input.text);
  const who = async (): Promise<MeteredGuest> => {
    // A first message: the visitor and their notice must exist before any model call.
    if (guest === null) guest = (await sessions.write(null, input.noticeVersion, (s) => s)).guest;
    return { id: guest.id, address: caller.address };
  };
  const outcome = await deps.reader.read({
    text: screened.text,
    screen: screened.result,
    state,
    who,
    words,
  });
  const held = holdSalesPay(state, outcome.changes, words.lexicon);
  const written = await sessions.write(guest, input.noticeVersion, (s) =>
    applyReadChanges(s, held.changes),
  );
  cookie.send(written.guest.token);
  const tail = await deps.recount({ id: written.guest.id, address: caller.address }, written.state);
  return deps.finish(cookie, written.guest, written.state, tail, {
    noticeVersion: input.noticeVersion,
    shown: input.shown,
    choice: outcome.choice,
    rulesOnly: outcome.rulesOnly,
    rulesOnlyNote: outcome.rulesOnly,
    leftOut: screened.result === 'clean' ? null : screened.result,
    payCheck: held.payCheck,
  });
}
