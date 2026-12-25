/** What the data layer tells a person. Fixed text: never an API message, never a path or a value. */
export const OFFLINE_WRITE = 'You are offline. Reconnect to save changes.';

/** A write that got no response may still have gone through, so it must not say it failed. */
export const UNKNOWN_OUTCOME =
  'We did not hear back, so this change may have gone through. Check before you try again.';

export function referenceOf(traceId: string): string {
  return traceId.slice(0, 8);
}
