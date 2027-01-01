/**
 * Calls for "let employers find me" (T-975). Stopping is one call with no confirmation step, and a
 * change to the facts or the block list is a PUT that also carries the acknowledged warning.
 */
import {
  callRoute,
  visibilityBlockSuggestions,
  visibilityGet,
  visibilityPut,
  visibilityRenew,
  visibilityWithdraw,
  type VisibilityBlockSuggestions,
  type VisibilityFacts,
  type VisibilityView,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export type { VisibilityBlockSuggestions, VisibilityFacts, VisibilityView };

export function loadVisibility(call: Call): Promise<Outcome<VisibilityView>> {
  return call((opts) => callRoute(visibilityGet, undefined, opts));
}

export function loadBlockSuggestions(call: Call): Promise<Outcome<VisibilityBlockSuggestions>> {
  return call((opts) => callRoute(visibilityBlockSuggestions, undefined, opts));
}

export function saveVisibility(
  call: Call,
  input: {
    readonly chosenFacts: VisibilityFacts;
    readonly blocks: readonly { companyId: string; source: 'current_job' | 'past_job' | 'added' }[];
  },
): Promise<Outcome<VisibilityView>> {
  return call((opts) =>
    callRoute(
      visibilityPut,
      { body: { ...input, blocks: [...input.blocks], warningAcknowledged: true } },
      opts,
    ),
  );
}

export function renewVisibility(call: Call): Promise<Outcome<VisibilityView>> {
  return call((opts) => callRoute(visibilityRenew, undefined, opts));
}

export function stopVisibility(call: Call): Promise<Outcome<VisibilityView>> {
  return call((opts) => callRoute(visibilityWithdraw, undefined, opts));
}
