/**
 * Server-side calls for the Agents screen (T-724, T-604 9c). Agents only draft: approve, reject and
 * execute are the visitor's own explicit actions, and "execute" hands the draft back as a `mailto:`
 * link or text to copy. Nothing here sends anything. A refusal by the API carries a closed reason
 * code (`AgentDenial`); it is passed through so the page can say why in plain words.
 */
import {
  ApiError,
  agentsActionApprove,
  agentsActionExecute,
  agentsActionReject,
  agentsActionsList,
  callRoute,
  type AgentActionView,
  type AgentDenial,
} from '@autopilot/contracts';
import { LIST_PAGE_SIZE } from './page-size.js';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';
import { isAgentDenial } from './agents-view.js';

export type { AgentActionView };

export type Handoff =
  | { readonly channel: 'mailto'; readonly url: string }
  | { readonly channel: 'copy'; readonly text: string };

/** A decision the API refused for a stated reason, or what happened. */
export type Decided<T> =
  { readonly denied: AgentDenial } | { readonly denied: null; readonly value: T };

/** Turns the API's closed denial codes into a value; a step-up request stays an ordinary failure so the page can ask for it. */
async function guarded<T>(run: () => Promise<T>): Promise<Decided<T>> {
  try {
    return { denied: null, value: await run() };
  } catch (err) {
    if (err instanceof ApiError) {
      const code = err.body.error.details?.[0]?.code;
      if (code !== undefined && code !== 'step_up_required' && isAgentDenial(code)) {
        return { denied: code };
      }
    }
    throw err;
  }
}

export function loadAgentActions(
  deps: SupportApiDeps,
): Promise<Outcome<readonly AgentActionView[]>> {
  return call(
    deps,
    async (opts) =>
      (await callRoute(agentsActionsList, { query: { limit: LIST_PAGE_SIZE } }, opts)).items,
  );
}

export function approveAction(
  deps: SupportApiDeps,
  id: string,
  stepUp = '',
): Promise<Outcome<Decided<true>>> {
  return call(
    deps,
    (opts) =>
      guarded(async () => {
        await callRoute(agentsActionApprove, { params: { actionId: id } }, opts);
        return true as const;
      }),
    stepUp,
  );
}

export function rejectAction(deps: SupportApiDeps, id: string): Promise<Outcome<Decided<true>>> {
  return call(deps, (opts) =>
    guarded(async () => {
      await callRoute(agentsActionReject, { params: { actionId: id } }, opts);
      return true as const;
    }),
  );
}

export function executeAction(
  deps: SupportApiDeps,
  id: string,
): Promise<Outcome<Decided<Handoff>>> {
  return call(deps, (opts) =>
    guarded(
      async () =>
        (await callRoute(agentsActionExecute, { params: { actionId: id } }, opts)).handoff,
    ),
  );
}
