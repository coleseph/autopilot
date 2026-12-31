/**
 * The last step of an answer that counted (T-865 D8): the sentences and the next question are made
 * from the counts, and the questions put are written to `asked` with the same compare-and-set as a
 * fact. If that write loses a race, the answer goes out without the question.
 */
import {
  type FactKey,
  type StartAnswer,
  type StartLine,
  type StartPay,
  type StartShown,
  type StartState,
} from '@autopilot/contracts';
import { markAsked, panelLines, reply, type PanelNames, type StartLexicon } from '@autopilot/core';
import type { Tail } from './counter';
import { explain } from './lines';
import type { StartWordsHolder } from './lexicon-load';
import type { Guest, GuestSessions } from './session';
import type { StartCookie } from './types';

export interface FinishArgs {
  readonly state: StartState;
  readonly tail: Tail;
  /** The visitor as saved; null when no row exists yet (nothing to write to). */
  readonly guest: Guest | null;
  readonly noticeVersion: number;
  readonly shown?: StartShown | undefined;
  readonly choice: StartAnswer['choice'];
  readonly rulesOnly: boolean;
  /** A typed message was read without a model: say so in words. */
  readonly rulesOnlyNote?: boolean;
  readonly leftOut?: 'cut' | 'unsure' | null;
  /** Sentences that come first (the answer to the pay question). */
  readonly before?: readonly StartLine[];
  /** A pay figure held back until the person says base or total. */
  readonly payCheck?: StartPay | null;
}

export interface FinishDeps {
  readonly sessions: GuestSessions;
  readonly words: StartWordsHolder;
  readonly cookie: StartCookie;
}

/** Names for the panel from the word lists; a name the lists do not know is left out. */
function namesOf(lex: StartLexicon | null): PanelNames {
  const titles = new Map<string, string>();
  const places = new Map<string, string>();
  for (const e of lex?.titles.values() ?? []) titles.set(e.id, e.name);
  for (const rows of lex?.places.values() ?? []) for (const r of rows) places.set(r.id, r.name);
  return {
    title: (id) => titles.get(id) ?? null,
    place: (id) => places.get(id) ?? null,
    state: (code) => code.replace('US-', ''),
  };
}

export async function finishAnswer(deps: FinishDeps, args: FinishArgs): Promise<StartAnswer> {
  const words = await deps.words.get();
  const { tail } = args;
  const explained = explain({
    state: args.state,
    counts: tail.counts,
    count: tail.count.is === 'ok' ? 'ok' : tail.count.is === 'refused' ? 'refused' : 'not_counted',
    jobsRefusedByLimit: tail.jobs.is === 'refused' && tail.jobs.by === 'limit',
    previous: args.shown?.fits ?? null,
    leftOut: args.leftOut ?? null,
    rulesOnlyNote: args.rulesOnlyNote === true,
    choice: args.choice === null ? null : args.choice.fact,
    choiceName: args.choice?.name ?? null,
    lexicon: words?.lexicon ?? null,
  });
  let state = args.state;
  let next = explained.next;
  if (explained.asked.length > 0) {
    const keys = explained.asked as readonly FactKey[];
    try {
      if (args.guest === null) throw new Error('no row');
      const written = await deps.sessions.write(args.guest, args.noticeVersion, (s) =>
        markAsked(s, keys),
      );
      deps.cookie.send(written.guest.token);
      state = written.state;
    } catch {
      next = null;
    }
  }
  const check = args.payCheck ?? null;
  const ask =
    check === null
      ? []
      : reply({ is: 'ask_pay_basis', amount: check.amount, period: check.period });
  return {
    state,
    panel: panelLines(state.facts, namesOf(words?.lexicon ?? null)),
    payCheck: check,
    count: tail.count,
    jobs: tail.jobs,
    rulesOnly: args.rulesOnly,
    choice: args.choice,
    lines: [
      ...(args.before ?? []),
      ...explained.lines,
      ...ask.map((l) => ({ id: l.id, text: l.text })),
    ],
    next,
  };
}

/** `finishAnswer` with what every route of the service has in common. */
export const finisher =
  (deps: { sessions: GuestSessions; words: StartWordsHolder; modelOn: boolean }) =>
  (
    cookie: StartCookie,
    guest: Guest | null,
    state: StartState,
    tail: Tail,
    more: Omit<FinishArgs, 'state' | 'tail' | 'guest' | 'choice' | 'rulesOnly'> &
      Partial<Pick<FinishArgs, 'choice' | 'rulesOnly'>>,
  ): Promise<StartAnswer> =>
    finishAnswer(
      { sessions: deps.sessions, words: deps.words, cookie },
      { state, tail, guest, choice: null, rulesOnly: !deps.modelOn, ...more },
    );
