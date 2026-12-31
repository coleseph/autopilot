/**
 * Calls for the AI consent choice (T-924). The phone's Privacy and AI screen uses all three; the API
 * decides what is allowed and records the answer, the version and the client.
 */
import {
  ApiError,
  aiConsentGet,
  aiConsentPut,
  aiConsentWithdraw,
  callRoute,
  type AiConsentAnswer,
  type AiConsentClient,
  type AiConsentView,
  type AiConsentWithdrawn,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export type { AiConsentView, AiConsentWithdrawn };

export function loadAiConsent(call: Call): Promise<Outcome<AiConsentView>> {
  return call((opts) => callRoute(aiConsentGet, undefined, opts));
}

/**
 * `version` is the disclosure version the person was shown. A newer one is a 409, which comes back as
 * the value `'stale'` so the screen can tell it from a rate limit.
 */
export function answerAiConsent(
  call: Call,
  body: {
    readonly answer: AiConsentAnswer;
    readonly version: number;
    readonly client: AiConsentClient;
  },
): Promise<Outcome<AiConsentView | 'stale'>> {
  return call(async (opts) => {
    try {
      return await callRoute(aiConsentPut, { body }, opts);
    } catch (err) {
      if (err instanceof ApiError && err.body.error.code === 'conflict') return 'stale' as const;
      throw err;
    }
  });
}

/** Turns AI off: new calls stop at once and the profile embeddings are deleted. */
export function withdrawAiConsent(
  call: Call,
  client: AiConsentClient,
): Promise<Outcome<AiConsentWithdrawn>> {
  return call((opts) => callRoute(aiConsentWithdraw, { query: { client } }, opts));
}
