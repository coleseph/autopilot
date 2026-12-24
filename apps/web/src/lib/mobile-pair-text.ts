/** Phone hand-off kinds and failure text (T-902). No server imports, so the browser part can use it. */
export type HandoffKind = 'pair' | 'step-up';

/** The only fragment keys a hand-off reads; any other key is dropped, never copied. */
export const HANDOFF_KEYS = [
  'redirect_uri',
  'code_challenge',
  'state',
  'device_label',
  't',
] as const;

/** What the hand-off pages show for each failure; never an API message or trace id. */
export const HANDOFF_FAILURE_TEXT: Readonly<Record<string, string>> = {
  signed_out: 'Your session has ended. Sign in again to continue.',
  step_up_required: 'Confirm it is you first.',
  enroll_factor: 'Add an authenticator app or a passkey to your account first, then try again.',
  limit_reached: 'Too many phones are connected. Disconnect one from your devices list first.',
  invalid: 'That did not work. Go back to the Autopilot app and try again.',
  not_found: 'That request has expired. Go back to the Autopilot app and try again.',
  unavailable: 'Something went wrong on our side. Try again in a moment.',
  link_pending:
    'Confirm or decline linking your Google account on the Autopilot website first, then try again from the app.',
};

export function handoffFailureText(reason: string): string {
  const own = Object.hasOwn(HANDOFF_FAILURE_TEXT, reason)
    ? HANDOFF_FAILURE_TEXT[reason]
    : undefined;
  return own ?? 'Something went wrong on our side. Try again in a moment.';
}
