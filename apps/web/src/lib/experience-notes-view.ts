/**
 * What a form's server action hands back when the screen answers (T-741 D11, and the start page).
 * Values go back to the form in the response only, so the words stay in the page's memory: never
 * in an address, in browser storage, in a cookie or in a log (docs/design/T-741.md D3).
 */
export interface NoteFormState {
  /** A fixed sentence for the person, or null. */
  readonly error: string | null;
  /** The one fixed question of the screen: the form then offers Yes and No. */
  readonly askAboutWork: boolean;
  /** What was submitted (or its cleaned version), so a refused press keeps the person's edits. */
  readonly values: Readonly<Record<string, string>>;
}

export const NOTE_IDLE: NoteFormState = { error: null, askAboutWork: false, values: {} };

/** The sentence after a cut; it never says what was cut. */
export const SCREEN_CUT_TEXT =
  'We took out a part that cannot be saved. Please read it again and press once more.';
