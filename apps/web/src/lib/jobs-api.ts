/**
 * Server-side calls for the Jobs feed (T-312). The calls live in `@autopilot/app-client/jobs`; web
 * supplies its cookie transport through `call()`, so every call carries the visitor's own cookies
 * and CSRF token.
 */
import * as api from '@autopilot/app-client/jobs';
import type {
  JobSearchQuery,
  PostingReportReason,
  Profile,
  QueueSkipReason,
  ShelfItem,
  ShelfKind,
} from '@autopilot/contracts';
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

export function loadShelf(
  deps: ApiDeps,
  profileId: string,
  kind: ShelfKind,
): Promise<Outcome<readonly ShelfItem[]>> {
  return api.loadShelf((fn) => call(deps, fn), profileId, kind);
}

export function saveMatch(deps: ApiDeps, matchId: string, saved: boolean) {
  return api.saveMatch((fn) => call(deps, fn), matchId, saved);
}

export function unskipMatch(deps: ApiDeps, matchId: string) {
  return api.unskipMatch((fn) => call(deps, fn), matchId);
}

/** T-962: search across every job, and one role with every place it was posted. */
export function searchJobs(deps: ApiDeps, q: JobSearchQuery) {
  return api.searchJobs((fn) => call(deps, fn), q);
}

export function loadRole(deps: ApiDeps, roleId: string) {
  return api.loadRole((fn) => call(deps, fn), roleId);
}
