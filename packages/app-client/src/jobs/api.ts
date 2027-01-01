/**
 * Calls for the Jobs feed (T-312). Every call goes through the API with the visitor's
 * own cookies and CSRF token; the API decides ownership and enforces the caps on accept.
 */
import {
  callRoute,
  postingsReport,
  profilesList,
  queueAccept,
  queueList,
  queueSave,
  queueShelf,
  queueSkip,
  queueUnskip,
  sponsorshipGet,
  sponsorshipReport,
  type PostingReportReason,
  type Profile,
  type QueueItem,
  type QueueSkipReason,
  type ShelfItem,
  type ShelfKind,
  type SponsorshipAnswer,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export interface Feed {
  readonly items: readonly QueueItem[];
  readonly remaining: { readonly day: number; readonly week: number };
  readonly heldCount: number;
}

export function loadProfiles(call: Call): Promise<Outcome<readonly Profile[]>> {
  return call(async (opts) => (await callRoute(profilesList, { query: {} }, opts)).items);
}

export function loadFeed(call: Call, profileId: string): Promise<Outcome<Feed>> {
  return call(async (opts) => {
    const r = await callRoute(queueList, { params: { profileId }, query: { limit: 100 } }, opts);
    return { items: r.items, remaining: r.remaining, heldCount: r.held.length };
  });
}

export function acceptMatch(call: Call, matchId: string) {
  return call((opts) => callRoute(queueAccept, { params: { matchId } }, opts));
}

/** Reports a posting (CO-16): hidden for this user, counted once, flagged for review at three users. */
export function reportJob(
  call: Call,
  jobId: string,
  reason: PostingReportReason,
  note: string | undefined,
) {
  return call((opts) =>
    callRoute(
      postingsReport,
      { params: { jobId }, body: note === undefined ? { reason } : { reason, note } },
      opts,
    ),
  );
}

export function skipMatch(call: Call, matchId: string, reason: QueueSkipReason) {
  return call((opts) => callRoute(queueSkip, { params: { matchId }, body: { reason } }, opts));
}

export function loadShelf(
  call: Call,
  profileId: string,
  kind: ShelfKind,
): Promise<Outcome<readonly ShelfItem[]>> {
  return call(
    async (opts) =>
      (await callRoute(queueShelf, { params: { profileId }, query: { kind } }, opts)).items,
  );
}

export function saveMatch(call: Call, matchId: string, saved: boolean) {
  return call((opts) => callRoute(queueSave, { params: { matchId }, body: { saved } }, opts));
}

export function unskipMatch(call: Call, matchId: string) {
  return call((opts) => callRoute(queueUnskip, { params: { matchId } }, opts));
}

/** T-855: the public disclosure history of the employer a company name matches, or none. */
export function loadSponsorship(call: Call, company: string): Promise<Outcome<SponsorshipAnswer>> {
  return call((opts) => callRoute(sponsorshipGet, { query: { company } }, opts));
}

/** T-855: "this company is not this employer"; the match is hidden for everybody until it is checked. */
export function reportSponsorship(call: Call, company: string, employerId: string) {
  return call((opts) => callRoute(sponsorshipReport, { body: { company, employerId } }, opts));
}
