/**
 * Calls for the needs-you queue on Today (T-410), moved from apps/web/src/lib/needs-you-api.ts
 * (T-905). The API decides ownership; the caller's transport supplies the session or bearer token.
 */
import {
  callRoute,
  needsYouList,
  needsYouResolve,
  type NeedsYouAction,
  type NeedsYouItem,
  type NeedsYouOutcome,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';
import { LIST_PAGE_SIZE } from '../page-size.js';

export type { NeedsYouAction, NeedsYouItem, NeedsYouOutcome };

export function loadNeedsYou(call: Call): Promise<Outcome<readonly NeedsYouItem[]>> {
  return call(
    async (opts) =>
      (await callRoute(needsYouList, { query: { limit: LIST_PAGE_SIZE } }, opts)).items,
  );
}

export interface ResolveInput {
  readonly action: NeedsYouAction;
  readonly text?: string;
  readonly save?: boolean;
  /** T-956: with `save`, a long answer to a plain question is used at every employer. */
  readonly reuseEverywhere?: boolean;
  /** T-956 `confirm_mapping`: the offered intent the person says the question asks. */
  readonly intentKey?: string;
}

export function resolveNeedsYou(
  call: Call,
  itemId: string,
  input: ResolveInput,
): Promise<Outcome<NeedsYouOutcome>> {
  return call(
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
              ...(input.save === true && input.reuseEverywhere === true
                ? { reuseEverywhere: true }
                : {}),
              ...(input.action === 'confirm_mapping' && input.intentKey !== undefined
                ? { intentKey: input.intentKey }
                : {}),
            },
          },
          opts,
        )
      ).outcome,
  );
}
