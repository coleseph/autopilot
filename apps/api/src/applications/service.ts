import type {
  ApplicationDetailView,
  ApplicationReview,
  ApplicationSnapshotView,
} from '@autopilot/contracts';
import {
  applications,
  getApplicationDetail,
  getCoverApproval,
  listApplications,
  listArtifacts,
  listReadyApplications,
  listReviewAnswers,
  loadApplicationDraft,
  loadApplicationEmployerVerdict,
  loadApplicationTarget,
  loadPrepApplication,
  loadTailoringInputs,
  readSnapshotMeta,
  requestAnswerPrep,
  isReplyAddressRef,
  loadRefRows,
  PLAIN_EMAIL_REF,
  type ReviewAnswerRow,
  type Tx,
} from '@autopilot/db';
import { assertPostingNotFlagged } from './posting-flagged';
import { coverSlotOf } from '@autopilot/ats-core';
import { postingTermsFrom, resumeVoiceRules } from '@autopilot/core';
import { currentOrigin } from '@autopilot/observability';
import { and, eq } from 'drizzle-orm';
import { AppError } from '@autopilot/contracts';
import {
  needsYou,
  openingAddresses,
  resolveAnswers,
  type AddressOpener,
  type ResolvedAnswer,
} from '../answers/resolved-answer';
import type { KeyProvider } from '../answers/types';
import type { Database, UserTx } from '../deps';
import { checkApplyUrl, type ReadyUrlOptions } from './ready';
import { loadInAppReview } from '@autopilot/sending';
import { approveOutside, outsideOnly, receiptView, withdrawInApp } from './in-app';
import { sendPress, sendView, type SendPressDeps } from './send-press';
import { reviewApproveCover, reviewEdit, reviewSkip } from './review-actions';
import { markSent, type SelfSentDeps } from './self-sent';
import type { ApplicationsService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

/**
 * Applications read side (T-411). Reads only: snapshots are written by the submit step. Without
 * adapters the ready list returns no `applyUrl` (default deny); production passes the API's own.
 */
export function createApplicationsService(
  opts: ReadyUrlOptions & {
    readonly sendPress?: SendPressDeps;
    /** T-1021: without it "I sent it myself" answers unavailable. */
    readonly selfSent?: SelfSentDeps;
  } = {
    adapters: [],
    allowFixtureHosts: false,
  },
  /** Opens the person's address for replies on the review page; without it the page answers 503. */
  owner?: { readonly db: Database; readonly keys: KeyProvider },
): ApplicationsService {
  // Without wiring, Send is never offered: the switch reads closed and sending reads stopped.
  const press: SendPressDeps = opts.sendPress ?? {
    runnerOpen: () => Promise.resolve(false),
    autoKilled: () => Promise.resolve(true),
    allowFixtureHosts: false,
  };
  const owns = async (tx: UserTx, userId: string, applicationId: string): Promise<boolean> => {
    const [row] = await db(tx)
      .select({ id: applications.id })
      .from(applications)
      .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
      .limit(1);
    return row !== undefined;
  };
  return {
    ownsApplication: owns,
    async list(tx, userId, filter) {
      const page = await listApplications(db(tx), userId, filter);
      return {
        items: page.items.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() })),
        nextCursor: page.nextCursor,
        total: page.total,
      };
    },
    async ready(tx, userId) {
      const rows = await listReadyApplications(db(tx), userId);
      return {
        items: rows.map((r) => ({
          applicationId: r.applicationId,
          title: r.title,
          company: r.company,
          ...checkApplyUrl(r.postingUrl, opts),
          approvedAt: r.approvedAt.toISOString(),
        })),
      };
    },
    async detail(tx, userId, applicationId) {
      const r = await getApplicationDetail(db(tx), userId, applicationId);
      if (r === null) return null;
      return {
        ...r,
        updatedAt: r.updatedAt.toISOString(),
        strengthParts: r.strengthParts as ApplicationDetailView['strengthParts'],
        timeline: r.timeline.map((e) => ({ ...e, at: e.at.toISOString() })),
        emails: r.emails.map((e) => ({
          ...e,
          receivedAt: e.receivedAt === null ? null : e.receivedAt.toISOString(),
        })),
      };
    },
    reviewEdit: (tx, userId, applicationId, input) =>
      reviewEdit(db(tx), userId, applicationId, input),
    reviewApproveCover: (tx, userId, applicationId) =>
      reviewApproveCover(db(tx), userId, applicationId),
    reviewApprove: (tx, userId, applicationId, input) =>
      approveOutside(db(tx), userId, applicationId, input),
    markSent: (userId, applicationId) => {
      if (opts.selfSent === undefined)
        throw new AppError('conflict', 'Marking sent is unavailable', [
          { path: 'state', code: 'unavailable' },
        ]);
      return markSent(opts.selfSent, userId, applicationId);
    },
    sendView: (tx, userId, applicationId) => sendView(db(tx), userId, applicationId, press),
    async sendPress(tx, userId, applicationId, input) {
      await outsideOnly(db(tx), applicationId);
      return sendPress(db(tx), userId, applicationId, input, press);
    },
    reviewSkip: (tx, userId, applicationId, input) =>
      reviewSkip(db(tx), userId, applicationId, input),
    receipt: (tx, _userId, applicationId) => receiptView(db(tx), applicationId),
    withdraw: (tx, userId, applicationId) => withdrawInApp(db(tx), userId, applicationId),
    async prepareAnswers(tx, userId, applicationId) {
      await assertPostingNotFlagged(db(tx), applicationId);
      return requestAnswerPrep(db(tx), userId, applicationId, currentOrigin());
    },
    openReview: (userId, applicationId) => {
      if (owner === undefined) throw new AppError('unavailable', 'the review is not configured');
      return openingAddresses(owner, userId, (tx, opener) =>
        readReview(tx, userId, applicationId, opener),
      );
    },
    async snapshot(tx, _userId, applicationId): Promise<ApplicationSnapshotView> {
      const meta = await readSnapshotMeta(db(tx), applicationId);
      const list = await listArtifacts(db(tx), applicationId);
      return {
        applicationId,
        snapshot:
          meta === null
            ? null
            : {
                id: meta.id,
                submittedAt: meta.submittedAt?.toISOString() ?? null,
                resumeArtifactId: meta.resumeArtifactId,
                coverArtifactId: meta.coverArtifactId,
                formSchemaId: meta.formSchemaId,
                answersDigest: meta.answersDigest,
              },
        artifacts: list.map((a) => ({
          id: a.id,
          kind: a.kind,
          contentSha256: a.contentSha256,
          factIds: [...a.factIds],
          promptVersion: a.promptVersion,
          createdAt: a.createdAt.toISOString(),
        })),
      };
    },
  };
}

/** One answer as the review screen shows it. */
function reviewAnswer(
  r: ReviewAnswerRow,
  shown: ResolvedAnswer,
  fieldLabel: string,
): ApplicationReview['answers'][number] {
  // Self-ID and other sensitive answers: the value never leaves the server. A row that is
  // waiting for the user says so even when it is sensitive.
  const sensitive = shown.kind === 'hidden';
  const needs = needsYou(r);
  return {
    fieldLabel,
    source: needs
      ? ('needs_you' as const)
      : r.decision === 'compose_text'
        ? ('composed' as const)
        : r.decision === 'derive'
          ? ('derived' as const)
          : r.answerRef?.startsWith('pack:') === true
            ? ('pack' as const)
            : ('bank' as const),
    value: needs
      ? null
      : shown.kind === 'text'
        ? shown.value
        : shown.kind === 'file'
          ? shown.name
          : null,
    sensitive,
    factIds: [...r.factIds],
  };
}

/** What the page needs to check an edit: the cited facts, the roles and the voice rules. */
function reviewContext(
  inputs: NonNullable<Awaited<ReturnType<typeof loadTailoringInputs>>>,
  resume: unknown,
): ApplicationReview['context'] {
  return {
    facts: inputs.facts
      .filter((f) => citedIn(resume, f.id))
      .map((f) => ({
        ...f,
        metricValue: f.metricValue ?? null,
        tools: [...(f.tools ?? [])],
      })),
    roles: inputs.roles,
    userSkills: inputs.skills,
    postingTerms: postingTermsFrom(inputs.posting.requirements),
    bannedPhrases: inputs.voice.bannedPhrases,
    voice: resumeVoiceRules(inputs.voice.styleFeatures),
  };
}

/** The review screen's data, read in one transaction of the owner. */
async function readReview(
  tx: Tx,
  userId: string,
  applicationId: string,
  opener: AddressOpener,
): Promise<ApplicationReview | null> {
  const target = await loadApplicationTarget(tx, applicationId);
  const draft = await loadApplicationDraft(tx, applicationId);
  if (target?.jobId == null || draft === null) return null;
  const inputs = await loadTailoringInputs(tx, userId, target.jobId);
  if (inputs === null) return null;
  const stored = await listReviewAnswers(tx, applicationId);
  const rows = await resolveAnswers(tx, userId, stored, opener);
  const second = stored.some((a) => !needsYou(a) && isReplyAddressRef(a.answerRef))
    ? (await loadRefRows(tx, userId, [PLAIN_EMAIL_REF]))[0]?.value
    : null;
  const cover = draft.coverLetter as { text: string; factIds: string[] } | null;
  const form = await loadPrepApplication(db(tx), userId, applicationId);
  const approval =
    cover === null || target.profileId === null
      ? 'approved'
      : await getCoverApproval(tx, target.profileId);
  return {
    applicationId,
    state: target.state as ApplicationReview['state'],
    draftVersion: draft.version,
    placementReasons: target.placementReasons,
    atExcludedEmployer: ['never', 'uncertain'].includes(
      await loadApplicationEmployerVerdict(db(tx), userId, applicationId),
    ),
    secondAddress: second ?? null,
    posting: {
      title: inputs.posting.title,
      company: inputs.posting.company ?? '',
      requirements: inputs.posting.requirements.map((r) => r.text),
    },
    inApp: await loadInAppReview(tx, userId, applicationId),
    resume: draft.resume as ApplicationReview['resume'],
    coverLetter:
      cover === null
        ? null
        : {
            text: cover.text,
            factIds: cover.factIds,
            firstApprovalPending: approval === 'needed',
          },
    noCoverPlace: cover === null && coverSlotOf(form?.schema ?? null).kind === 'none',
    context: reviewContext(inputs, draft.resume),
    answers: rows.map(({ row, shown }) =>
      reviewAnswer(row, shown, draft.fieldLabels[row.fieldSignature] ?? 'Question'),
    ),
  };
}

/** True when any bullet, summary line or skill in the draft cites the fact. */
function citedIn(resume: unknown, factId: string): boolean {
  return JSON.stringify(resume).includes(factId);
}
