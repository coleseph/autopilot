/**
 * Server-side calls for the Jobs feed (T-312). The calls live in `@autopilot/app-client/jobs`; web
 * supplies its cookie transport through `call()`, so every call carries the visitor's own cookies
 * and CSRF token.
 */
import * as api from '@autopilot/app-client/jobs';
import type { PostingReportReason, Profile, QueueSkipReason } from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type ApiDeps = SupportApiDeps;
export type { Feed } from '@autopilot/app-client/jobs';

export function loadProfiles(deps: ApiDeps): Promise<Outcome<readonly Profile[]>> {
  return api.loadProfiles((fn) => call(deps, fn));
}

export function loadFeed(deps: ApiDeps, profileId: string): Promise<Outcome<api.Feed>> {
  return api.loadFeed((fn) => call(deps, fn), profileId);
}

export function acceptMatch(deps: ApiDeps, matchId: string) {
  return api.acceptMatch((fn) => call(deps, fn), matchId);
}

/** Reports a posting (CO-16): hidden for this user, counted once, flagged for review at three users. */
export function reportJob(
  deps: ApiDeps,
  jobId: string,
  reason: PostingReportReason,
  note: string | undefined,
) {
  return api.reportJob((fn) => call(deps, fn), jobId, reason, note);
}

export function skipMatch(deps: ApiDeps, matchId: string, reason: QueueSkipReason) {
  return api.skipMatch((fn) => call(deps, fn), matchId, reason);
}
