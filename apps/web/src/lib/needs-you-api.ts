/**
 * Server-side calls for the needs-you queue on Today (T-410). Like the support page, every call
 * goes through the API with the visitor's own cookies and CSRF token; the API decides ownership.
 */
import {
  callRoute,
  needsYouList,
  needsYouResolve,
  type NeedsYouAction,
  type NeedsYouItem,
  type NeedsYouOutcome,
} from '@autopilot/contracts';
import { LIST_PAGE_SIZE } from './page-size.js';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type ApiDeps = SupportApiDeps;

export function loadNeedsYou(deps: ApiDeps): Promise<Outcome<readonly NeedsYouItem[]>> {
  return call(
    deps,
    async (opts) =>
      (await callRoute(needsYouList, { query: { limit: LIST_PAGE_SIZE } }, opts)).items,
  );
}

export interface ResolveInput {
  readonly action: NeedsYouAction;
  readonly text?: string;
  readonly save?: boolean;
}

export function resolveNeedsYou(
  deps: ApiDeps,
  itemId: string,
  input: ResolveInput,
): Promise<Outcome<NeedsYouOutcome>> {
  return call(
    deps,
    async (opts) =>
      (
        await callRoute(
          needsYouResolve,
          {
            params: { itemId },
            body: {
              action: input.action,
              ...(input.text === undefined ? {} : { text: input.text }),
              ...(input.save === undefined ? {} : { save: input.save }),
            },
          },
          opts,
        )
      ).outcome,
  );
}
