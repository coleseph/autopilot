/**
 * Server-side calls for the AI consent choice (T-924). Like every other page the calls carry the
 * visitor's own cookies and CSRF token; the API decides what is allowed and records the answer.
 */
import {
  ApiError,
  aiConsentGet,
  aiConsentPut,
  aiConsentWithdraw,
  callRoute,
  type AiConsentAnswer,
  type AiConsentView,
  type AiConsentWithdrawn,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export function loadAiConsent(deps: SupportApiDeps): Promise<Outcome<AiConsentView>> {
  return call(deps, (opts) => callRoute(aiConsentGet, undefined, opts));
}

/**
 * `version` is the disclosure version the person was shown. A newer one is a 409, which comes back
 * as the value `'stale'` so the page can tell it from a rate limit (also `limit_reached`).
 */
export function answerAiConsent(
  deps: SupportApiDeps,
  answer: AiConsentAnswer,
  version: number,
): Promise<Outcome<AiConsentView | 'stale'>> {
  return call(deps, async (opts) => {
    try {
      return await callRoute(aiConsentPut, { body: { answer, version, client: 'web' } }, opts);
    } catch (err) {
      if (err instanceof ApiError && err.body.error.code === 'conflict') return 'stale' as const;
      throw err;
    }
  });
}

export function withdrawAiConsent(deps: SupportApiDeps): Promise<Outcome<AiConsentWithdrawn>> {
  return call(deps, (opts) => callRoute(aiConsentWithdraw, { query: { client: 'web' } }, opts));
}
