/**
 * Server-side calls for "let employers find me" (T-975). The calls live in
 * `@autopilot/app-client/visibility`; web supplies its cookie transport through `call()`.
 */
import * as api from '@autopilot/app-client/visibility';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export function loadVisibility(deps: SupportApiDeps): Promise<Outcome<api.VisibilityView>> {
  return api.loadVisibility((fn) => call(deps, fn));
}

export function loadBlockSuggestions(
  deps: SupportApiDeps,
): Promise<Outcome<api.VisibilityBlockSuggestions>> {
  return api.loadBlockSuggestions((fn) => call(deps, fn));
}

export function saveVisibility(
  deps: SupportApiDeps,
  input: Parameters<typeof api.saveVisibility>[1],
): Promise<Outcome<api.VisibilitySave>> {
  return api.saveVisibility((fn) => call(deps, fn), input);
}

export function renewVisibility(deps: SupportApiDeps): Promise<Outcome<api.VisibilityView>> {
  return api.renewVisibility((fn) => call(deps, fn));
}

export function stopVisibility(deps: SupportApiDeps): Promise<Outcome<api.VisibilityView>> {
  return api.stopVisibility((fn) => call(deps, fn));
}
