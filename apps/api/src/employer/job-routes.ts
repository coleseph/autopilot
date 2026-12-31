/**
 * Employer job routes (T-968 part 3, docs/design/T-968.md section 7): write a job and its form,
 * preview, publish, close, reopen, versions and the suppressed voluntary counts. Publishing never
 * lists a job: it stores a version and leaves the job `checking` for the listing worker (D9). The
 * content hash, the certifying flag and the register's verdicts are always computed here from the
 * stored draft, never taken from the caller.
 */
import { FormSchemaSchema } from '@autopilot/ats-core';
import { AppError } from '@autopilot/contracts';
import {
  employerJobsClose,
  employerJobsCreate,
  employerJobsForm,
  employerJobsGet,
  employerJobsList,
  employerJobsPreview,
  employerJobsPublish,
  employerJobsReopen,
  employerJobsUpdate,
  employerJobsVersion,
  employerJobsVersions,
  employerJobsVoluntaryCounts,
  employerPlacesFind,
  employerQuestionLibrary,
  type EmployerJob,
  type EmployerPlace,
} from '@autopilot/contracts/employer';
import {
  employerFormSave,
  employerFormVersionGet,
  employerFormVersionList,
  employerJobAudit,
  employerJobClose,
  employerJobCreate,
  employerJobGet,
  employerJobList,
  employerJobPublish,
  employerJobReopen,
  employerJobUpdate,
  employerPlacesFind as findPlaces,
  employerPlacesOf,
  employerVoluntaryCounts,
  type EmployerFormVersionRow,
  type EmployerJobRow,
  type EmployerJobSummaryRow,
  type EmployerPlaceRow,
  type Tx,
} from '@autopilot/db';
import {
  compileNativeForm,
  CURRENT_SELF_ID_BLOCK,
  EMPLOYER_LIBRARY,
  EMPLOYER_LIBRARY_VERSION,
  NATIVE_FORM_CAPS,
  SELF_ID_BLOCKS,
} from '@autopilot/intents';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import {
  blockedIssues,
  codesOf,
  findingsOf,
  missingFields,
  parseForm,
  previewOf,
  publishIssues,
  refuse,
  storedDraft,
  toWire,
} from './job-form';
import { defineEmployerRoute } from './routing';
import type { EmployerDeps } from './types';

type Register = (app: FastifyInstance, deps: EmployerDeps) => void;

const notFound = () => new AppError('not_found', 'Not found');
const iso = (d: Date | null) => (d === null ? null : d.toISOString());

const summary = (j: EmployerJobSummaryRow) => ({
  id: j.id,
  title: j.title,
  status: j.status,
  closingAt: iso(j.closingAt),
  closedAt: iso(j.closedAt),
  liveVersion: j.liveVersion,
  updatedAt: j.updatedAt.toISOString(),
});
const place = (p: EmployerPlaceRow): z.input<typeof EmployerPlace> => ({
  id: p.id,
  name: p.name,
  region: p.region,
  country: p.country,
});
const version = (v: EmployerFormVersionRow) => ({
  id: v.id,
  n: v.n,
  live: v.live,
  createdAt: v.createdAt.toISOString(),
});

async function jobOr404(tx: Tx, id: string, lock = false): Promise<EmployerJobRow> {
  const job = await employerJobGet(tx, id, { lock });
  if (job === null) throw notFound();
  return job;
}

async function view(tx: Tx, id: string): Promise<z.input<typeof EmployerJob>> {
  const job = await jobOr404(tx, id);
  const places = await employerPlacesOf(tx, job.placeIds);
  const draft = storedDraft(job.draft);
  return {
    ...summary(job),
    description: job.description,
    places: places.map(place),
    workplace: job.remotePolicy,
    remoteCountries: [...job.remoteCountries],
    pay: job.pay === null ? null : { ...job.pay, wide: job.pay.max > 2 * job.pay.min },
    holdCodes: [...job.holdCodes],
    form: toWire(draft),
    findings: findingsOf(draft, codesOf(job, places)),
  };
}

const EDIT_HANDLERS: Readonly<Record<string, Register>> = {
  [employerJobsList.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerJobsList, {
      handler: async ({ tx }) => ({ items: (await employerJobList(tx)).map(summary) }),
    });
  },
  [employerJobsCreate.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerJobsCreate, {
      handler: async ({ tx, params, body, principal, traceId }) => {
        const made = await employerJobCreate(
          tx,
          { orgId: params.orgId, createdBy: principal.employerUserId, title: body.title },
          traceId,
        );
        if (made === 'too_many_drafts')
          throw new AppError('conflict', 'This organisation has too many drafts already');
        return made;
      },
    });
  },
  [employerJobsGet.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerJobsGet, {
      handler: ({ tx, params }) => view(tx, params.jobId),
    });
  },
  [employerJobsUpdate.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerJobsUpdate, {
      handler: async ({ tx, params, body, traceId }) => {
        const { workplace, closingAt, placeIds, ...rest } = body;
        const before = await jobOr404(tx, params.jobId, true);
        const ids = placeIds === undefined ? undefined : [...new Set(placeIds)];
        if (ids !== undefined && (await employerPlacesOf(tx, ids)).length !== ids.length)
          throw refuse([{ path: 'placeIds', code: 'unknown_place' }]);
        // A job in checks or listed keeps its pay range (AC 4), description and place; the database
        // refuses the missing range too.
        if (before.status === 'checking' || before.status === 'listed') {
          const next = {
            pay: rest.pay === undefined ? before.pay : rest.pay,
            description: rest.description ?? before.description,
            placeIds: ids ?? before.placeIds,
            remotePolicy: workplace ?? before.remotePolicy,
          };
          const missing = missingFields(next, await employerPlacesOf(tx, next.placeIds));
          if (missing.length > 0) throw refuse(missing);
        }
        const closes = closingAt == null ? closingAt : new Date(closingAt);
        if (closes != null && closes.getTime() <= deps.now())
          throw refuse([{ path: 'closingAt', code: 'closing_date_past' }]);
        const changed = await employerJobUpdate(
          tx,
          params.jobId,
          { ...rest, remotePolicy: workplace, placeIds: ids, closingAt: closes },
          traceId,
        );
        if (!changed) throw notFound();
        return view(tx, params.jobId);
      },
    });
  },
  [employerJobsForm.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerJobsForm, {
      handler: async ({ tx, params, body, principal, traceId }) => {
        const job = await jobOr404(tx, params.jobId, true);
        const draft = parseForm(body);
        const places = await employerPlacesOf(tx, job.placeIds);
        const findings = findingsOf(draft, codesOf(job, places));
        const blocked = blockedIssues(findings);
        if (blocked.length > 0) throw refuse(blocked);
        await employerFormSave(
          tx,
          { ...params, updatedBy: principal.employerUserId, draft },
          traceId,
        );
        return { findings };
      },
    });
  },
};

const PUBLISH_HANDLERS: Readonly<Record<string, Register>> = {
  [employerJobsPublish.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerJobsPublish, {
      handler: async ({ tx, params, body, traceId }) => {
        const job = await jobOr404(tx, params.jobId, true);
        if (job.status === 'closed')
          throw new AppError('conflict', 'This job is closed; reopen it first');
        if (job.status === 'held')
          throw new AppError('conflict', 'Our team is looking at this job; it cannot change yet');
        const draft = storedDraft(job.draft);
        const reasons = new Map(body.flagReasons.map((r) => [r.questionId, r.because]));
        const places = await employerPlacesOf(tx, job.placeIds);
        const issues = publishIssues({
          job,
          places,
          draft,
          reasons: new Set(reasons.keys()),
          now: deps.now(),
        });
        if (issues.length > 0 || draft === null) throw refuse(issues);
        const form = compileNativeForm(draft);
        const done = await employerJobPublish(tx, { jobId: job.id, ...form }, traceId);
        if (done.kind === 'publish_cap')
          throw new AppError('rate_limited', 'This organisation has published enough for today');
        const flagged = findingsOf(draft, codesOf(job, places)).filter((f) => f.verdict === 'flag');
        // Section 4: the reason is audited, by question id and code only.
        for (const f of flagged)
          await employerJobAudit(
            tx,
            `job.flag_reason.${reasons.get(f.questionId) ?? 'none'}`,
            { kind: 'job_question', id: `${done.versionId}:${f.questionId}` },
            traceId,
          );
        const after = await jobOr404(tx, job.id);
        return {
          status: after.status === 'listed' ? ('listed' as const) : ('checking' as const),
          version: done.n,
        };
      },
    });
  },
  [employerJobsClose.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerJobsClose, {
      handler: async ({ tx, params, traceId }) => {
        const r = await employerJobClose(tx, params.jobId, traceId);
        if (r === 'not_found') throw notFound();
        if (r === 'not_published') throw new AppError('conflict', 'This job was never published');
        return { status: 'closed' as const };
      },
    });
  },
  [employerJobsReopen.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerJobsReopen, {
      handler: async ({ tx, params, body, traceId }) => {
        const closing = body.closingAt === null ? null : new Date(body.closingAt);
        const r = await employerJobReopen(tx, params.jobId, closing, traceId);
        if (r === 'checking' || r === 'held') return { status: r };
        if (r === 'not_found') throw notFound();
        if (r === 'not_closed') throw new AppError('conflict', 'This job is not closed');
        if (r === 'reopen_cap')
          throw new AppError('rate_limited', 'You have reopened enough jobs for today');
        throw refuse([{ path: r === 'closing_date_past' ? 'closingAt' : 'pay', code: r }]);
      },
    });
  },
};

const READ_HANDLERS: Readonly<Record<string, Register>> = {
  [employerJobsPreview.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerJobsPreview, {
      handler: async ({ tx, params }) => {
        const draft = storedDraft((await jobOr404(tx, params.jobId)).draft);
        return { questions: draft === null ? [] : previewOf(compileNativeForm(draft).schema) };
      },
    });
  },
  [employerJobsVersions.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerJobsVersions, {
      handler: async ({ tx, params }) => {
        await jobOr404(tx, params.jobId);
        return { items: (await employerFormVersionList(tx, params.jobId)).map(version) };
      },
    });
  },
  [employerJobsVersion.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerJobsVersion, {
      handler: async ({ tx, params }) => {
        const v = await employerFormVersionGet(tx, params.jobId, params.versionId);
        if (v === null) throw notFound();
        return { ...version(v), questions: previewOf(FormSchemaSchema.parse(v.schema)) };
      },
    });
  },
  [employerJobsVoluntaryCounts.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerJobsVoluntaryCounts, {
      handler: async ({ tx, params, traceId }) => {
        await jobOr404(tx, params.jobId);
        const r = await employerVoluntaryCounts(tx, params.jobId, traceId);
        return { asOf: iso(r.asOf), cells: [...r.cells] };
      },
    });
  },
  [employerQuestionLibrary.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerQuestionLibrary, {
      handler: () => {
        const block = SELF_ID_BLOCKS[CURRENT_SELF_ID_BLOCK];
        if (block === undefined) throw new Error('the current self-ID block is missing');
        return Promise.resolve({
          version: EMPLOYER_LIBRARY_VERSION,
          questions: EMPLOYER_LIBRARY.map((e) => ({
            intent: e.intent,
            wording: e.wording,
            answerType: e.answerType,
            options: [...(e.options ?? [])],
          })),
          voluntaryBlock: {
            intro: block.intro,
            questions: block.questions.map((q) => ({
              wording: q.wording,
              options: [...q.options],
            })),
          },
          caps: {
            library: NATIVE_FORM_CAPS.library,
            custom: NATIVE_FORM_CAPS.custom,
            total: NATIVE_FORM_CAPS.fields,
          },
        });
      },
    });
  },
  [employerPlacesFind.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerPlacesFind, {
      handler: async ({ tx, body }) => ({ items: (await findPlaces(tx, body.text)).map(place) }),
    });
  },
};

export const JOB_HANDLERS: Readonly<Record<string, Register>> = {
  ...EDIT_HANDLERS,
  ...PUBLISH_HANDLERS,
  ...READ_HANDLERS,
};
