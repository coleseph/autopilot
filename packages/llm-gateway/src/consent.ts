/**
 * Consent to AI data use (T-924, docs/design/T-924.md D4 and D5). The gateway, the embedder and the
 * speech adapter each take a required `consent` port, so a composition root that forgets one does
 * not compile. A call that names a user is refused unless that user has an answer of `granted` at
 * the current disclosure version. The check runs on every call with no cache (a withdrawal must
 * stop the next call), after the input checks and before the cache, the budget and the transport.
 *
 * Calls with `userId: null` are not covered: they are all-S0 routes (job text, batches), refused
 * earlier by `prepare` for any route that is not all-S0, so no user data can reach them.
 */
import { LlmGatewayError } from './errors.js';

export interface ConsentPort {
  /**
   * True when the user's recorded answer is `granted` at the current version. Throws when the answer
   * cannot be read; the caller then refuses the call (fail closed).
   */
  isGranted(userId: string): Promise<boolean>;
}

/** Throws `consent_required` unless the user granted; `consent_unavailable` when the read failed. */
export async function requireConsent(
  port: ConsentPort,
  userId: string,
  route: string,
): Promise<void> {
  let granted: boolean;
  try {
    granted = await port.isGranted(userId);
  } catch (err) {
    throw new LlmGatewayError(
      'consent_unavailable',
      'could not read the AI consent answer',
      route,
      {
        cause: err,
      },
    );
  }
  if (!granted) {
    throw new LlmGatewayError(
      'consent_required',
      'the user has not allowed AI use at the current version',
      route,
    );
  }
}
