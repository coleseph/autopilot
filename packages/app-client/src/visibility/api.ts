/**
 * Calls for "let employers find me" (T-975). Stopping is one call with no confirmation step, and a
 * change to the facts or the block list is a PUT that also carries the acknowledged warning.
 */
import {
  ApiError,
  callRoute,
  visibilityBlockSuggestions,
  visibilityGet,
  visibilityPut,
  visibilityRenew,
  visibilityWithdraw,
  type VisibilityBlockSuggestions,
  type VisibilityFacts,
  type VisibilitySeen,
  type VisibilityView,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export type { VisibilityBlockSuggestions, VisibilityFacts, VisibilitySeen, VisibilityView };

/** A save either went through, or found that visibility changed elsewhere and wrote nothing. */
export type VisibilitySave =
  { readonly changed: false; readonly view: VisibilityView } | { readonly changed: true };

function changedElsewhere(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    err.body.error.code === 'conflict' &&
    err.body.error.details?.some((d) => d.code === 'changed_elsewhere') === true
  );
}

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
    /** What the screen was showing; the API refuses the save when the person's state differs. */
    readonly seen: VisibilitySeen;
  },
): Promise<Outcome<VisibilitySave>> {
  return call(async (opts): Promise<VisibilitySave> => {
    try {
      const view = await callRoute(
        visibilityPut,
        { body: { ...input, blocks: [...input.blocks], warningAcknowledged: true } },
        opts,
      );
      return { changed: false, view };
    } catch (err) {
      if (changedElsewhere(err)) return { changed: true };
      throw err;
    }
  });
}

export function renewVisibility(call: Call): Promise<Outcome<VisibilityView>> {
  return call((opts) => callRoute(visibilityRenew, undefined, opts));
}

export function stopVisibility(call: Call): Promise<Outcome<VisibilityView>> {
  return call((opts) => callRoute(visibilityWithdraw, undefined, opts));
}
