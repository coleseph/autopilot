/**
 * The answer-override form (T-921 D9). One field, as the contract's body has: the answer text, 1 to
 * 4000 characters. Like web, an empty answer is refused beside the field and never sent; the text is
 * sent as typed. The answer is personal: it is shown and sent, never logged, never traced, and the
 * API never returns it, so after a save the box is empty again.
 */
import { issueText } from '@autopilot/app-client/profiles';

/** Every field of the override body. */
export const OVERRIDE_FIELDS = ['value'] as const;
export const OVERRIDE_MAX = 4000;

export type OverrideInput =
  { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string };

export function overrideInput(text: string): OverrideInput {
  return text.trim() === ''
    ? { ok: false, error: issueText('too_small') }
    : { ok: true, value: text };
}
