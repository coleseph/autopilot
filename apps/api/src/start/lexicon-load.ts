/**
 * The word lists of the start page (T-866 D2), held in memory. Built from the title catalogue and the
 * US rows of `geo_places`, which are public data. The first load happens on the first message; one
 * load runs at a time. After a day the next message starts a new one in the background, and while it
 * runs, or if it fails, the old lists stay. If the first load fails there are no lists: the message
 * route answers 503, and the form still works.
 */
import {
  buildLexicon,
  buildWordLists,
  type PlaceRow,
  type StartLexicon,
  type TitleRow,
  type WordLists,
} from '@autopilot/core';
import { normalizeTitle } from '@autopilot/db';

export const LEXICON_MAX_AGE_MS = 24 * 3_600_000;
/** After a failed load no new one starts for this long, so that a down database is not asked per message. */
export const LEXICON_RETRY_MS = 30_000;

export interface StartWords {
  readonly lexicon: StartLexicon;
  readonly lists: WordLists;
}

export interface LexiconRows {
  readonly titles: readonly TitleRow[];
  readonly places: readonly PlaceRow[];
}

export interface StartWordsHolder {
  /** The lists, or null when there are none yet. Never throws. */
  get(): Promise<StartWords | null>;
}

export function createWordsHolder(deps: {
  readonly load: () => Promise<LexiconRows>;
  /** Told, with a code and no text, when a load fails. The alarm is on this. */
  readonly failed: (err: unknown) => void;
  readonly now?: () => number;
}): StartWordsHolder {
  const now = deps.now ?? Date.now;
  let have: { readonly words: StartWords; readonly at: number } | null = null;
  let running: Promise<void> | null = null;
  let lastFailure = Number.NEGATIVE_INFINITY;

  const build = (rows: LexiconRows): StartWords => {
    const lexicon = buildLexicon(rows.titles, rows.places, { normalize: normalizeTitle });
    return { lexicon, lists: buildWordLists(lexicon) };
  };

  const reload = (): Promise<void> => {
    running ??= deps
      .load()
      .then((rows) => {
        have = { words: build(rows), at: now() };
      })
      .catch((err: unknown) => {
        lastFailure = now();
        deps.failed(err);
      })
      .finally(() => {
        running = null;
      });
    return running;
  };

  return {
    async get() {
      if (have === null) {
        if (running === null && now() - lastFailure < LEXICON_RETRY_MS) return null;
        await reload();
      } else if (now() - have.at >= LEXICON_MAX_AGE_MS && now() - lastFailure >= LEXICON_RETRY_MS) {
        reload().catch(() => undefined);
      }
      return have?.words ?? null;
    },
  };
}
