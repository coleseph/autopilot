/**
 * Calls for the "Support access" page (T-512, docs/design/T-512.md section 3.2), moved from
 * apps/web/src/lib/support-api.ts (T-905). Nothing here decides who may see what; the API does.
 * A step-up grant rides in the caller's `Call`. Failures are the closed `FailureReason` set.
 */
import {
  authStepUpChallenge,
  callRoute,
  supportActivity,
  supportGrantsCreate,
  supportGrantsList,
  supportGrantsRevoke,
  type SupportActivityItem,
  type SupportDuration,
  type SupportGrant,
  type SupportScope,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export interface SupportPageData {
  readonly grants: readonly SupportGrant[];
  readonly activity: readonly SupportActivityItem[];
  readonly hasMore: boolean;
}

export function loadSupportPage(call: Call): Promise<Outcome<SupportPageData>> {
  return call(async (opts) => {
    const [grants, activity] = await Promise.all([
      callRoute(supportGrantsList, undefined, opts),
      callRoute(supportActivity, { query: { limit: 50 } }, opts),
    ]);
    return {
      grants: grants.items,
      activity: activity.items,
      hasMore: activity.nextBefore !== null,
    };
  });
}

export interface CreateGrantInput {
  readonly scopes: readonly SupportScope[];
  readonly duration: SupportDuration;
  readonly ticketRef?: string;
}

export function createGrant(call: Call, input: CreateGrantInput): Promise<Outcome<SupportGrant>> {
  return call((opts) =>
    callRoute(
      supportGrantsCreate,
      {
        body: {
          scopes: [...input.scopes],
          duration: input.duration,
          ...(input.ticketRef ? { ticketRef: input.ticketRef } : {}),
        },
      },
      opts,
    ),
  );
}

export function revokeGrant(call: Call, grantId: string): Promise<Outcome<SupportGrant>> {
  return call((opts) => callRoute(supportGrantsRevoke, { params: { grantId } }, opts));
}

export function startStepUp(call: Call): Promise<Outcome<{ challengeId: string }>> {
  return call((opts) => callRoute(authStepUpChallenge, undefined, opts));
}
