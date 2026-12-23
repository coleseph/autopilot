/**
 * Wording and pure helpers for the Manual-lane copy sheet (T-732 §4, §6). Shared with its tests.
 * A hidden (S3) row shows its label and a "Show" link only; its value is never part of the sheet.
 */
import type { CopySheetView } from './copy-sheet-api.js';

/** A shown sensitive value is cleared from the screen after this long (T-732 §4). */
export const REVEAL_CLEAR_MS = 2 * 60 * 1000;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type SheetRow = CopySheetView['rows'][number];

export const NOT_MANUAL_TEXT =
  'This application is not one you send yourself, so it has no copy sheet. Open it to see where it is.';

export const HIDDEN_NOTE =
  'Sensitive answer. It stays hidden until you choose to show it, after a check that it is you.';

export const CLIPBOARD_NOTE =
  'Copied. It is on your clipboard until you copy something else or clear it.';

/** The rows a person can copy now, in form order; the rest are listed after them. */
export function summary(rows: readonly SheetRow[]): string {
  const missing = rows.filter((r) => r.kind === 'needs_you').length;
  if (missing === 0) return `${String(rows.length)} answers are ready to copy.`;
  return `${String(rows.length - missing)} answers are ready to copy. ${String(missing)} still need your answer.`;
}

/** Only an http(s) link is offered as the posting; the API checks this too. */
export function safePostingUrl(url: string | null): string | null {
  if (url === null) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}
