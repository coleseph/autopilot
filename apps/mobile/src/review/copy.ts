/**
 * The phone's own words on the review screen (T-919). Everything web also says comes from
 * `@autopilot/app-client/review`; these are only where the phone acts differently from a web page.
 */

/** Web asks for a reload; the phone has already loaded the new version and asks again. */
export const DRAFT_CHANGED_PHONE =
  'This draft changed since you opened it. The new version is shown now. Look again, then approve.';

/** Refusals of Send after which the phone has already loaded the current state (T-969). */
export const SEND_CHANGED_PHONE = {
  draft_changed:
    'This draft changed since you opened it. The new version is shown now. Look again, then send.',
  form_changed:
    'The company changed its form since you opened this. The new one is shown now. Look again, then send.',
  state: 'This application had already moved on. Nothing new was sent.',
} as const;

/** Web's approved note, shown with HANDOFF_PHONE: a phone never submits (T-732). */
export const APPROVED_NOTE = 'Approved, ready to submit. Editing a line sends it back for review.';

/**
 * The write's client key as the API wants it: a UUID (version 4 layout) made from the data layer's
 * 16 random bytes, so a retry tap after no response carries the same key and is the same decision.
 */
export function clientKeyOf(idempotencyKey: string): string {
  const h = idempotencyKey.padEnd(32, '0').slice(0, 32).split('');
  h[12] = '4';
  h[16] = ((parseInt(h[16] ?? '8', 16) & 3) | 8).toString(16);
  const s = h.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}
