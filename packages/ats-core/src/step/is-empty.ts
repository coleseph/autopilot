/**
 * Empty or not, and nothing else (T-754 D6, ADR-0040 limit 5).
 *
 * This is the only file under `step/` that may look at what a control holds. Each function turns
 * that look into a boolean on the spot: nothing already on the page is kept, returned, shown or
 * sent. `sources.test.ts` fails if any other file under `step/` reads `.value`, `.checked` or
 * `.files`, and if anything here is asynchronous, so a check and the write that follows it cannot
 * be separated.
 */
export interface TextLike {
  readonly value: string;
  /** A half-typed date or number has an empty value and `badInput` true: that is not empty. */
  readonly validity?: { readonly badInput: boolean } | null;
}
export interface FileLike {
  readonly files: { readonly length: number } | null;
}
export interface CheckLike {
  readonly checked: boolean;
}
export interface SelectLike {
  readonly selectedIndex: number;
  readonly options: ArrayLike<{ readonly value: string; readonly disabled: boolean }>;
}

export function textIsEmpty(el: TextLike): boolean {
  return el.value.length === 0 && el.validity?.badInput !== true;
}

export function fileIsEmpty(el: FileLike): boolean {
  return el.files === null || el.files.length === 0;
}

/** A radio group or a set of checkboxes is empty when none of them is chosen. */
export function groupIsEmpty(els: readonly CheckLike[]): boolean {
  return els.every((e) => !e.checked);
}

/** A select is empty when nothing is chosen or the chosen entry is a placeholder. */
export function selectIsEmpty(el: SelectLike): boolean {
  const chosen = el.selectedIndex < 0 ? undefined : el.options[el.selectedIndex];
  return chosen === undefined || chosen.disabled || chosen.value.length === 0;
}
