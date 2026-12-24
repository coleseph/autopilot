import { ANSWER_TEXT, CONSENT_FAILURE_TEXT, WITHDRAWN_TEXT } from '../lib/ai-consent-view.js';

/** The result of the last consent action, from `?consent=` (a closed set; anything else shows nothing). */
export function ConsentNotice({ code }: { code: string | string[] | undefined }) {
  if (code === 'granted' || code === 'declined') return <p role="status">{ANSWER_TEXT[code]}</p>;
  if (code === 'withdrawn') return <p role="status">{WITHDRAWN_TEXT}</p>;
  if (code === 'invalid') return <p role="alert">{CONSENT_FAILURE_TEXT.invalid}</p>;
  if (code === 'failed') return <p role="alert">{CONSENT_FAILURE_TEXT.unavailable}</p>;
  return null;
}
