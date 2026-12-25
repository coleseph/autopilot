/**
 * Server-side calls for the needs-you queue on Today (T-410). The calls live in
 * `@autopilot/app-client/needs-you` (T-905); web supplies its cookie transport through `call()`, so
 * every call goes through the API with the visitor's own cookies and CSRF token.
 */
import * as api from '@autopilot/app-client/needs-you';
import type { NeedsYouItem, NeedsYouOutcome } from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type ApiDeps = SupportApiDeps;
export type { ResolveInput } from '@autopilot/app-client/needs-you';

export function loadNeedsYou(deps: ApiDeps): Promise<Outcome<readonly NeedsYouItem[]>> {
  return api.loadNeedsYou((fn) => call(deps, fn));
}

export function resolveNeedsYou(
  deps: ApiDeps,
  itemId: string,
  input: api.ResolveInput,
): Promise<Outcome<NeedsYouOutcome>> {
  return api.resolveNeedsYou((fn) => call(deps, fn), itemId, input);
}
