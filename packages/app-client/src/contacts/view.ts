/** Wording for the contacts screen (T-604), moved from apps/web/src/lib/contacts-api.ts (T-905). */
export const ADD_NOTICE: Readonly<Record<string, string>> = {
  added: 'Contact added.',
  duplicate: 'You already have this contact.',
  cap: 'You have added the most contacts allowed this week. Try again next week.',
  suppressed: 'This person has asked not to be contacted, so the contact was not added.',
  marked: 'Marked. Nobody will be able to contact this address through Autopilot.',
};

export const FAILURE_TEXT: Readonly<Record<string, string>> = {
  invalid: 'Check the name and email address and try again.',
  signed_out: 'Your session ended. Sign in again.',
  not_found: 'That contact was not found.',
  unavailable: 'Contacts are unavailable right now. Nothing was changed.',
};

export const failureText = (reason: string): string =>
  Object.hasOwn(FAILURE_TEXT, reason)
    ? (FAILURE_TEXT[reason] ?? 'Contacts are unavailable right now. Nothing was changed.')
    : 'Contacts are unavailable right now. Nothing was changed.';
