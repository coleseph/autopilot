/**
 * The screen on every line the person saves (T-741 D11, docs/design/T-741.md). Entries and facts
 * are stored in plain text, embedded and used for tailoring, so the T-864 screen stands before the
 * bank and again before a text is embedded or sent to a model. Pure.
 *
 * - `clean`: saved.
 * - `cut`: not saved as typed; the caller offers the text without the cut part.
 * - `unsure`: one fixed question. A "yes" saves it with a mark, the hash of exactly that text.
 *
 * The wording never names a category. Nothing here says which rule fired, and no caller may log,
 * count or store a cut, a question or a "no": the mark says only "confirmed to be about work".
 */
import { sha256Hex } from '../policy/sha256.js';
import { screenStartText } from '../start/screen.js';

export const ABOUT_WORK_QUESTION =
  'Is this about your work, and not about your own health, religion or background?';

export type SaveGate =
  /** Save. `mark` is true only when an unsure text was confirmed to be about work. */
  | { readonly result: 'save'; readonly mark: boolean }
  | { readonly result: 'cut' }
  | { readonly result: 'ask' };

/** Decides a save over every text of one write (a fact's text; an entry's title and employer). */
export function gateSavedTexts(texts: readonly string[], aboutWork: boolean): SaveGate {
  const results = texts.filter((t) => t.trim() !== '').map((t) => screenStartText(t).result);
  if (results.includes('cut')) return { result: 'cut' };
  if (results.includes('unsure'))
    return aboutWork ? { result: 'save', mark: true } : { result: 'ask' };
  return { result: 'save', mark: false };
}

/** What the page offers after a `cut`, and the route that screens a text on request. */
export function screenForOffer(text: string): { result: 'clean' | 'cut' | 'unsure'; text: string } {
  const r = screenStartText(text);
  return { result: r.result, text: r.result === 'cut' ? r.text : text };
}

/** The mark for these fields, in this order: the hash of exactly what the gate saw. */
export const aboutWorkMark = (texts: readonly (string | null | undefined)[]): string =>
  sha256Hex(texts.map((t) => t ?? '').join('\n'));

/**
 * True when a stored text may go to an embedder or a model: the screen says `clean`, or the mark
 * fits it exactly. Rows from before the gate have no mark and are checked here on every use.
 */
export function mayLeaveForModel(
  texts: readonly (string | null | undefined)[],
  mark: string | null,
): boolean {
  const present = texts.filter(
    (t): t is string => t !== null && t !== undefined && t.trim() !== '',
  );
  if (present.every((t) => screenStartText(t).result === 'clean')) return true;
  return mark !== null && mark === aboutWorkMark(texts);
}
