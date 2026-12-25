/**
 * Server-side calls for the Agents screen (T-724, T-604 9c). The calls live in
 * `@autopilot/app-client/agents`; web supplies its cookie transport through `call()`, and the
 * step-up cookie for an approval. Agents only draft; nothing here sends anything.
 */
import * as api from '@autopilot/app-client/agents';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type { AgentActionView, Decided, Handoff } from '@autopilot/app-client/agents';

export function loadAgentActions(
  deps: SupportApiDeps,
): Promise<Outcome<readonly api.AgentActionView[]>> {
  return api.loadAgentActions((fn) => call(deps, fn));
}

export function approveAction(
  deps: SupportApiDeps,
  id: string,
  stepUp = '',
): Promise<Outcome<api.Decided<true>>> {
  return api.approveAction((fn) => call(deps, fn, stepUp), id);
}

export function rejectAction(
  deps: SupportApiDeps,
  id: string,
): Promise<Outcome<api.Decided<true>>> {
  return api.rejectAction((fn) => call(deps, fn), id);
}

export function executeAction(
  deps: SupportApiDeps,
  id: string,
): Promise<Outcome<api.Decided<api.Handoff>>> {
  return api.executeAction((fn) => call(deps, fn), id);
}
