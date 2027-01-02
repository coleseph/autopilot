/**
 * Draft step (T-412 production data). Tailors the resume and, when the application has a profile,
 * the cover letter for one application, then stores both as the application's draft so the review
 * screen can show them. Nothing is stored unless the tailored resume passed the provenance
 * validator; a cover letter that cannot be written does not block the resume. Failures are
 * `needs_you` outcomes, never a half-written draft. No resume or letter text is logged.
 *
 * The draft workflow (T-704) calls this while the application is `drafting`. The save locks the
 * application row and writes only if it is still `drafting`, so a withdraw or a user move that
 * lands meanwhile stops it (`moved`). It is safe to call again: one draft per application, the
 * latest run wins.
 */
import { coverSlotOf, FormSchemaSchema, type CoverSlot } from '@autopilot/ats-core';
import {
  type DataAccess,
  loadApplicationTarget,
  loadPrepApplication,
  saveDraftWhileDrafting,
} from '@autopilot/db';
import { currentOrigin, withSpan } from '@autopilot/observability';
import type { QuestionMatcher } from '../apply/fields.js';
import { coverDrafts } from './metrics.js';
import type { PlaceDeps } from './place.js';
import {
  composeCoverLetterForJob,
  type CoverDeps,
  type CoverOutcome,
  type CoverRequest,
} from '../cover/cover.js';
import {
  tailorResumeForJob,
  type TailorDeps,
  type TailorNeedsYouReason,
  type TailorOutcome,
} from '../tailor/tailor.js';

export interface DraftDeps extends TailorDeps, CoverDeps, PlaceDeps {
  readonly data: DataAccess;
  /** T-956 part 4: classifies form questions when the answers are prepared before placing. */
  readonly matcher: QuestionMatcher;
  /** Overridable for tests; default to the real steps. */
  readonly tailor?: (
    deps: TailorDeps,
    req: { readonly userId: string; readonly jobId: string },
  ) => Promise<TailorOutcome>;
  /** T-982: where a letter could go on a form; `coverSlotOf` unless a test sets it. */
  readonly coverSlot?: (schema: unknown) => CoverSlot;
  readonly cover?: (deps: CoverDeps, req: CoverRequest) => Promise<CoverOutcome>;
  /** T-821: the wait between two looks at a form that is still being read; `DBOS.sleepms` unless a test sets it. */
  readonly formWaitSleep?: (ms: number) => Promise<void>;
  /** T-821: an application has been held over an hour by a form still being read. */
  readonly onFormHeld?: () => void;
}

export interface DraftRequest {
  readonly userId: string;
  readonly applicationId: string;
  /** Name for the cover letter sign-off (the user's preferred name); null signs off without one. */
  readonly signoffName: string | null;
}

export type DraftNeedsYouReason =
  | TailorNeedsYouReason
  | 'application_not_found'
  | 'no_job'
  /** T-821: the job's form was still being read after a day (draft/form-wait.ts). */
  | 'form_being_read';

export type DraftOutcome =
  | {
      readonly kind: 'ok';
      /** 'none' when the application has no profile or the letter could not be written. */
      readonly cover: 'drafted' | 'none';
      readonly coverRequiresApproval: boolean;
      readonly promptVersion: string;
    }
  | { readonly kind: 'needs_you'; readonly reason: DraftNeedsYouReason }
  /** The application left `drafting` while the draft was written; nothing was saved. */
  | { readonly kind: 'moved' };

export function draftApplication(deps: DraftDeps, req: DraftRequest): Promise<DraftOutcome> {
  return withSpan('draft.application', () => run(deps, req), { applicationId: req.applicationId });
}

function atsOf(schema: unknown): 'greenhouse' | 'lever' | 'ashby' | 'autopilot' | 'unknown' {
  const form = FormSchemaSchema.safeParse(schema);
  return form.success ? form.data.ats : 'unknown';
}

/** Form field signature to the employer's label, from the job's stored form (the one answers use). */
export function fieldLabelsOf(schema: unknown): Record<string, string> {
  const form = FormSchemaSchema.safeParse(schema);
  return form.success
    ? Object.fromEntries(form.data.fields.map((f) => [f.signature, f.label]))
    : {};
}

async function run(deps: DraftDeps, req: DraftRequest): Promise<DraftOutcome> {
  const { target, schema } = await deps.data.withUserTx(req.userId, async (tx) => ({
    target: await loadApplicationTarget(tx, req.applicationId),
    schema: (await loadPrepApplication(tx, req.userId, req.applicationId))?.schema ?? null,
  }));
  if (target === null) return { kind: 'needs_you', reason: 'application_not_found' };
  if (target.jobId === null) return { kind: 'needs_you', reason: 'no_job' };

  const tailor = deps.tailor ?? tailorResumeForJob;
  const resume = await tailor(deps, { userId: req.userId, jobId: target.jobId });
  if (resume.kind !== 'ok') return { kind: 'needs_you', reason: resume.reason };

  // T-982: the letter is written only when the form can carry one (or nothing is known about the form).
  const slot = (deps.coverSlot ?? coverSlotOf)(schema);
  let letter: CoverOutcome | null = null;
  if (target.profileId !== null && slot.kind !== 'none') {
    const cover = deps.cover ?? composeCoverLetterForJob;
    letter = await cover(deps, {
      userId: req.userId,
      jobId: target.jobId,
      profileId: target.profileId,
      signoffName: req.signoffName,
    });
  }
  const written = letter?.kind === 'ok' ? letter : null;
  if (target.profileId !== null)
    coverDrafts.add(1, {
      ats: atsOf(schema),
      outcome: slot.kind === 'none' ? 'no_place' : written === null ? 'not_written' : 'written',
    });

  const saved = await deps.data.withUserTx(req.userId, (tx) =>
    saveDraftWhileDrafting(tx, {
      userId: req.userId,
      applicationId: req.applicationId,
      resume: resume.doc,
      coverLetter: written === null ? null : { text: written.text, factIds: [...written.factIds] },
      fieldLabels: fieldLabelsOf(schema),
      promptVersion: resume.promptVersion,
      trace: currentOrigin(),
      citedFactIds: [...resume.factIds, ...(written?.factIds ?? [])],
    }),
  );
  if (saved.kind === 'moved') return { kind: 'moved' };
  return {
    kind: 'ok',
    cover: written === null ? 'none' : 'drafted',
    coverRequiresApproval: written?.requiresApproval ?? false,
    promptVersion: resume.promptVersion,
  };
}
