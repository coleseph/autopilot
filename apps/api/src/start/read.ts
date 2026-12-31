/**
 * Reading one typed message (T-866 D1 steps 2 to 5). Rules first, in code, with no model and no
 * clock. A model is asked only when D4 says so, and it sees only the words that `pickModelWords`
 * took from the lists: `selectGuestWords` is called in this file and nowhere else (a lint rule holds
 * it there). What the model answers is a proposal that `resolveModelTitles` checks. The text of the
 * message lives in the local variables of the functions below; it is on no object that is logged,
 * traced, stored or thrown.
 */
import type { StartAnswer, StartState } from '@autopilot/contracts';
import {
  pickModelWords,
  readByRules,
  resolveModelTitles,
  shouldCallModel,
  type ModelTitle,
  type ReadChange,
  type ReadChoice,
  type Screened,
} from '@autopilot/core';
import { readStartMessage, selectGuestWords, type Gateway } from '@autopilot/llm-gateway';
import type { StartWords } from './lexicon-load';
import type { MeteredGuest, StartMeter } from './meter';
import { startRead, startTitle } from './metrics';

/** A model call that takes longer than this is given up on, and the rules' reading stands. */
export const MODEL_TIMEOUT_MS = 4_000;

/** What the reader asks of a model: the titles that these words describe. Rejects on any failure. */
export interface StartModel {
  titles(who: MeteredGuest, words: readonly string[]): Promise<readonly ModelTitle[]>;
}

/** The model through the gateway as a visitor's call (T-863 D6). */
export function gatewayModel(gateway: Pick<Gateway, 'run'>): StartModel {
  return {
    async titles(who, words) {
      const call = gateway.run(
        readStartMessage,
        { guest: { id: who.id, address: who.address } },
        // eslint-disable-next-line no-restricted-syntax -- the one place that makes visitor words (T-866 D5)
        { words: selectGuestWords(words) },
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('timeout'));
        }, MODEL_TIMEOUT_MS);
      });
      try {
        return (await Promise.race([call, late])).output.titles;
      } finally {
        clearTimeout(timer);
        // A call that lost the race is still settled by the gateway; its failure is not ours to handle.
        call.catch(() => undefined);
      }
    },
  };
}

export interface MessageRead {
  readonly changes: readonly ReadChange[];
  readonly choice: StartAnswer['choice'];
  readonly rulesOnly: boolean;
}

const choiceOf = (c: ReadChoice): NonNullable<StartAnswer['choice']> => ({
  fact: c.fact,
  name: c.name,
  options: c.options.slice(0, 3).map((o) => ({ id: o.id, name: o.name })),
});

/** At most one choice, titles first. */
function firstChoice(all: readonly ReadChoice[]): StartAnswer['choice'] {
  const pick = all.find((c) => c.fact === 'titles') ?? all[0];
  return pick === undefined ? null : choiceOf(pick);
}

export interface MessageReader {
  read(args: {
    readonly text: string;
    readonly screen: Screened['result'];
    readonly state: StartState;
    /** Makes the visitor if there is none yet, and records the notice. Called only before a model call. */
    readonly who: () => Promise<MeteredGuest>;
    readonly words: StartWords;
  }): Promise<MessageRead>;
}

export function createMessageReader(deps: {
  readonly model: StartModel | null;
  readonly meter: StartMeter;
  readonly failed: (err: unknown) => void;
}): MessageReader {
  const { model, meter } = deps;

  /** Null when no model was used: it was not wanted, not allowed or it failed (then `error`). */
  async function ask(
    who: MeteredGuest,
    sent: readonly string[],
    args: { state: StartState; words: StartWords },
  ): Promise<ReturnType<typeof resolveModelTitles> | 'error'> {
    if (model === null) return 'error';
    try {
      const proposed = await model.titles(who, sent);
      return resolveModelTitles(proposed, sent, args.words.lexicon, args.words.lists, args.state);
    } catch (err) {
      deps.failed(err);
      return 'error';
    }
  }

  return {
    async read({ text, screen, state, who, words }) {
      const rules = readByRules(text, words.lexicon, state);
      const wanted = screen !== 'unsure' && shouldCallModel(rules, state, text, words.lists);
      const sent = wanted ? pickModelWords(rules.unread, words.lists) : [];
      let outcome: 'rules' | 'model' | 'rules_after_error' | 'nothing' =
        rules.changes.length > 0 || rules.choices.length > 0 ? 'rules' : 'nothing';
      let used = false;
      let found: ReturnType<typeof resolveModelTitles> | null = null;
      if (wanted && sent.length > 0 && model !== null) {
        // The visitor's own number first (past it, rules only), then the visitor, then the call.
        const guest = await who();
        if (await meter.message(guest)) {
          const asked = await ask(guest, sent, { state, words });
          used = asked !== 'error';
          found = asked === 'error' ? null : asked;
          outcome = asked === 'error' ? 'rules_after_error' : 'model';
        }
      }
      const changes = [...rules.changes, ...(found?.changes ?? [])];
      const choice = firstChoice([...rules.choices, ...(found?.choice ? [found.choice] : [])]);
      startRead.add(1, { outcome });
      const hasTitle = changes.some((c) => c.key === 'titles' && c.value !== null);
      startTitle.add(1, {
        outcome: hasTitle ? 'fact' : choice?.fact === 'titles' ? 'choice' : 'none',
      });
      // Rules only: a model was wanted and not used, or there is none to ask.
      return { changes, choice, rulesOnly: model === null || (wanted && sent.length > 0 && !used) };
    },
  };
}
