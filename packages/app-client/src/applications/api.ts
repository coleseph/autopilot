/**
 * Reads for the Applications pipeline and the application detail (T-505, T-707), moved from
 * apps/web/src/pipeline/api-source.ts (T-905). Pure mapping from the API's list and detail views
 * to the view model in `view.ts`; a failure is the closed `FailureReason` set, never invented data.
 * Linked emails carry a classification and a date only (S2).
 */
import {
  applicationsDetail,
  applicationsList,
  applicationsReady,
  callRoute,
  type ApplicationDetailView,
  type ApplicationListItem,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';
import {
  STATE_LABEL,
  isHandBack,
  lastHandBackAfterClick,
  type PipelineApplication,
} from './view.js';

/** Pages read per request of the board: 10 x 50 applications. */
const MAX_PAGES = 10;

/** One application ready to submit on the user's computer (T-732 section 5): names and a date only. */
export interface ReadyApplication {
  readonly id: string;
  readonly title: string;
  readonly company: string;
  readonly approvedAt: string;
}

const PART_LABEL: Readonly<Record<ApplicationDetailView['strengthParts'][number]['key'], string>> =
  {
    requirementCoverage: 'Requirements covered',
    seniorityFit: 'Seniority fit',
    compFit: 'Pay fit',
    locationFit: 'Location fit',
    recency: 'Freshness',
    rerank: 'Overall read of the posting',
  };

const ACTOR = { user: 'you', agent: 'agent', system: 'system' } as const;

/** "interview_request" becomes "Interview request": a label only, never a subject or body. */
export function categoryLabel(category: string | null): string {
  if (category === null || category === '') return 'Email';
  const t = category.replaceAll('_', ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function fromListItem(a: ApplicationListItem): PipelineApplication {
  return {
    id: a.id,
    title: a.title,
    company: a.company,
    profile: a.profile,
    state: a.state,
    lane: a.lane,
    updatedAt: a.updatedAt,
    strength: a.strength,
    strengthParts: [],
    timeline: [],
    emails: [],
    postingUnderReview: false,
    repliesToInbox: false,
    sentReported: a.sentReported,
    hasReceipt: false,
  };
}

export function fromDetail(d: ApplicationDetailView): PipelineApplication {
  return {
    ...fromListItem(d),
    postingUnderReview: d.postingUnderReview,
    repliesToInbox: d.repliesToInbox,
    handedBack: d.timeline.some((e) => isHandBack(e.fromState, e.toState)),
    handedBackAfterClick: lastHandBackAfterClick(d.timeline),
    hasReceipt: d.hasReceipt === true,
    strengthParts: d.strengthParts.map((p) => ({ label: PART_LABEL[p.key], score: p.score })),
    timeline: d.timeline.map((e) => ({
      at: e.at,
      label:
        e.fromState === null
          ? `Started as ${STATE_LABEL[e.toState].toLowerCase()}`
          : `Moved to ${STATE_LABEL[e.toState].toLowerCase()}`,
      actor: ACTOR[e.actor],
    })),
    emails: d.emails.map((e) => ({
      id: e.id,
      kindLabel: categoryLabel(e.category),
      receivedAt: e.receivedAt ?? '',
    })),
  };
}

/** Every application for the board, up to ten pages of 50, newest pages last as the API sends them. */
export function loadApplications(call: Call): Promise<Outcome<PipelineApplication[]>> {
  return call(async (opts) => {
    const out: PipelineApplication[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const res = await callRoute(
        applicationsList,
        { query: cursor === undefined ? {} : { cursor } },
        opts,
      );
      out.push(...res.items.map(fromListItem));
      if (res.nextCursor === null) break;
      cursor = res.nextCursor;
    }
    return out;
  });
}

/** Approved applications waiting to be submitted on the computer, oldest approval first. */
export function loadReady(call: Call): Promise<Outcome<ReadyApplication[]>> {
  return call(async (opts) => {
    const res = await callRoute(applicationsReady, {}, opts);
    return res.items.map((r) => ({
      id: r.applicationId,
      title: r.title,
      company: r.company,
      approvedAt: r.approvedAt,
    }));
  });
}

/** One application with its strength parts, timeline and linked emails; `not_found` when absent. */
export function loadApplication(
  call: Call,
  applicationId: string,
): Promise<Outcome<PipelineApplication>> {
  return call(async (opts) =>
    fromDetail(await callRoute(applicationsDetail, { params: { applicationId } }, opts)),
  );
}
