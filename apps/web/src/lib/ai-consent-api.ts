/**
 * Server-side calls for the AI consent choice (T-924). Like every other page the calls carry the
 * visitor's own cookies and CSRF token; the API decides what is allowed and records the answer.
 */
import {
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

/** `version` is the disclosure version the person was shown; a newer one is refused (409). */
export function answerAiConsent(
  deps: SupportApiDeps,
  answer: AiConsentAnswer,
  version: number,
): Promise<Outcome<AiConsentView>> {
  return call(deps, (opts) =>
    callRoute(aiConsentPut, { body: { answer, version, client: 'web' } }, opts),
  );
}

export function withdrawAiConsent(deps: SupportApiDeps): Promise<Outcome<AiConsentWithdrawn>> {
  return call(deps, (opts) => callRoute(aiConsentWithdraw, { query: { client: 'web' } }, opts));
}
