/**
 * Server-side calls for the Jobs feed (T-312). Every call goes through the API with the visitor's
 * own cookies and CSRF token; the API decides ownership and enforces the caps on accept.
 */
import {
  callRoute,
  postingsReport,
  profilesList,
  queueAccept,
  queueList,
  queueSkip,
  type PostingReportReason,
  type Profile,
  type QueueItem,
  type QueueSkipReason,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type ApiDeps = SupportApiDeps;

export interface Feed {
  readonly items: readonly QueueItem[];
  readonly remaining: { readonly day: number; readonly week: number };
  readonly heldCount: number;
}

export function loadProfiles(deps: ApiDeps): Promise<Outcome<readonly Profile[]>> {
  return call(deps, async (opts) => (await callRoute(profilesList, { query: {} }, opts)).items);
}

export function loadFeed(deps: ApiDeps, profileId: string): Promise<Outcome<Feed>> {
  return call(deps, async (opts) => {
    const r = await callRoute(queueList, { params: { profileId }, query: { limit: 100 } }, opts);
    return { items: r.items, remaining: r.remaining, heldCount: r.held.length };
  });
}

export function acceptMatch(deps: ApiDeps, matchId: string) {
  return call(deps, (opts) => callRoute(queueAccept, { params: { matchId } }, opts));
}

/** Reports a posting (CO-16): hidden for this user, counted once, flagged for review at three users. */
export function reportJob(
  deps: ApiDeps,
  jobId: string,
  reason: PostingReportReason,
  note: string | undefined,
) {
  return call(deps, (opts) =>
    callRoute(
      postingsReport,
      { params: { jobId }, body: note === undefined ? { reason } : { reason, note } },
      opts,
    ),
  );
}

export function skipMatch(deps: ApiDeps, matchId: string, reason: QueueSkipReason) {
  return call(deps, (opts) =>
    callRoute(queueSkip, { params: { matchId }, body: { reason } }, opts),
  );
}
