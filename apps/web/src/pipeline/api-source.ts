/**
 * Production pipeline source (T-707): the Applications board and table, the application detail page
 * and the Today queues read `GET /v1/applications` and `GET /v1/applications/:id` with the visitor's
 * own cookies. Failures become `PipelineUnavailableError`, so the pages show their error state and
 * never invented data. The fixture source (instrumentation.ts) stays for browser tests only.
 */
import {
  applicationsDetail,
  applicationsList,
  applicationsReady,
  callRoute,
  type ApplicationDetailView,
  type ApplicationListItem,
} from '@autopilot/contracts';
import { call, type SupportApiDeps } from '../lib/support-api.js';
import { PipelineUnavailableError, type PipelineSource } from './source-types.js';
import { STATE_LABEL, type PipelineApplication } from './view.js';
import { serverDeps } from '../lib/server-api.js';

/** Pages read per request of the board: 10 x 50 applications; the Applications page says when cut. */
export const MAX_PAGES = 10;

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
  };
}

export function fromDetail(d: ApplicationDetailView): PipelineApplication {
  return {
    ...fromListItem(d),
    postingUnderReview: d.postingUnderReview,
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

async function deps(): Promise<SupportApiDeps> {
  return await serverDeps();
}

export function createApiPipelineSource(): PipelineSource {
  return {
    async list() {
      const d = await deps();
      const out: PipelineApplication[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < MAX_PAGES; i++) {
        const res = await call(d, (opts) =>
          callRoute(applicationsList, { query: cursor === undefined ? {} : { cursor } }, opts),
        );
        if (!res.ok) throw new PipelineUnavailableError();
        out.push(...res.value.items.map(fromListItem));
        if (res.value.nextCursor === null) break;
        cursor = res.value.nextCursor;
      }
      return out;
    },
    async ready() {
      const res = await call(await deps(), (opts) => callRoute(applicationsReady, {}, opts));
      if (!res.ok) throw new PipelineUnavailableError();
      return res.value.items.map((r) => ({
        id: r.applicationId,
        title: r.title,
        company: r.company,
        approvedAt: r.approvedAt,
      }));
    },
    async get(applicationId) {
      const res = await call(await deps(), (opts) =>
        callRoute(applicationsDetail, { params: { applicationId } }, opts),
      );
      if (res.ok) return fromDetail(res.value);
      if (res.reason === 'not_found') return null;
      throw new PipelineUnavailableError();
    },
  };
}
