/**
 * The review actions (T-708, docs/design/T-708.md section 5): edit, approve the cover template,
 * approve and skip. Each runs in the caller's user transaction, so the check, the write, the event,
 * the outbox row and the audit row commit together. The checks run in the order the design fixes,
 * and every refusal carries a stable detail code and never a label or a value.
 */
import { assertPostingNotFlagged } from './posting-flagged';
import {
  AppError,
  type FieldIssue,
  type ReviewDraftSaved,
  type ApplicationReview,
  type SkipReason,
} from '@autopilot/contracts';
import {
  buildProvenanceContext,
  InvalidTransitionError,
  issueSpan,
  validateCoverEdit,
  validateTailoredResume,
  postingTermsFrom,
  type IssueSpan,
  type ProvenanceIssue,
  type TailoredResume,
} from '@autopilot/core';
import {
  applyTransition,
  approvedAt,
  approveCoverTemplate,
  ClientKeyReusedError,
  eventWithClientKey,
  getCoverApproval,
  loadApplicationEmployerVerdict,
  loadApplicationTarget,
  loadDraftMeta,
  loadTailoringInputs,
  lockReviewTarget,
  openNeedsYouRefs,
  saveDraftEdit,
  voidPendingPress,
  type Tx,
} from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';

const trace = () => currentOrigin();
const user = (userId: string): `user:${string}` => `user:${userId}`;

const conflict = (message: string, path: string, code: string, more: FieldIssue[] = []): AppError =>
  new AppError('conflict', message, [{ path, code }, ...more]);
const stateRefusal = (state: string): AppError =>
  conflict('The application is not in a state that allows this', 'state', state);
const keyReused = (): AppError =>
  conflict(
    'This request key was already used for another action',
    'clientKey',
    'client_key_reused',
  );

/** Maps what the state machine and the key store refuse onto the API's 409s. */
function mapRefusal(err: unknown): never {
  if (err instanceof InvalidTransitionError) throw stateRefusal(err.from);
  if (err instanceof ClientKeyReusedError) throw keyReused();
  throw err;
}

async function lockTarget(tx: Tx, applicationId: string) {
  const target = await lockReviewTarget(tx, applicationId);
  if (target === null) throw new AppError('not_found', 'application not found');
  return target;
}

/** The text a provenance path points at, for the span; '' when the path is a header or a skill list. */
function claimTextAt(resume: TailoredResume, path: string): string {
  if (path === 'summary') return resume.summary?.text ?? '';
  const m = /^sections\[(\d+)\]\.bullets\[(\d+)\]$/u.exec(path);
  if (m === null) return '';
  return resume.sections[Number(m[1])]?.bullets[Number(m[2])]?.text ?? '';
}

const issueOf = (i: ProvenanceIssue, span: IssueSpan): FieldIssue => ({
  path: i.path,
  code: i.code,
  span,
});

export interface EditInput {
  readonly clientKey: string;
  readonly baseVersion: number;
  readonly resume: ApplicationReview['resume'];
  readonly coverLetter?: { readonly text: string; readonly factIds: string[] };
}

type TailoringInputs = NonNullable<Awaited<ReturnType<typeof loadTailoringInputs>>>;

/** Every blocking provenance issue in an edited resume and cover letter (none: the edit may save). */
function editIssues(
  resume: TailoredResume,
  coverLetter: EditInput['coverLetter'],
  inputs: TailoringInputs,
  provenance: ReturnType<typeof buildProvenanceContext>,
): FieldIssue[] {
  const details: FieldIssue[] = [];
  for (const i of validateTailoredResume(resume, provenance).issues) {
    if (i.severity !== 'block') continue;
    details.push(issueOf(i, issueSpan(claimTextAt(resume, i.path), i)));
  }
  if (coverLetter !== undefined) {
    const company = inputs.posting.company?.trim() ?? '';
    const cover = validateCoverEdit(coverLetter, {
      provenance,
      posting:
        company === ''
          ? null
          : {
              company,
              title: inputs.posting.title,
              summary: '',
              terms: postingTermsFrom(inputs.posting.requirements).slice(0, 30),
            },
    });
    for (const i of cover.issues) if (i.severity === 'block') details.push(issueOf(i, i.span));
  }
  return details;
}

/** The approval covered the old draft: back to review in the same transaction. */
async function reviseApproved(
  tx: Tx,
  userId: string,
  applicationId: string,
  clientKey: string,
): Promise<string> {
  try {
    const r = await applyTransition(tx, {
      applicationId,
      event: 'revise',
      actor: user(userId),
      reason: 'draft_edited',
      trace: trace(),
      clientKey,
    });
    // T-1011: a press covered the old draft only.
    await voidPendingPress(tx, applicationId, 'revised');
    return r.to;
  } catch (err) {
    return mapRefusal(err);
  }
}

/**
 * A client that does not know `header.kind` (T-844) leaves it out. The stored kind is filled in, so
 * saving an edit never turns a project into a job; a kind that is given is checked like the title.
 */
function withKinds(resume: TailoredResume, roles: TailoringInputs['roles']): TailoredResume {
  const kinds = new Map(roles.map((r) => [r.id, r.kind]));
  return {
    ...resume,
    sections: resume.sections.map((s) => {
      const kind = s.header.kind ?? kinds.get(s.roleId);
      return kind === undefined || kind === 'role' ? s : { ...s, header: { ...s.header, kind } };
    }),
  };
}

export async function reviewEdit(
  tx: Tx,
  userId: string,
  applicationId: string,
  input: EditInput,
): Promise<ReviewDraftSaved> {
  const edited: TailoredResume = { ...input.resume, summary: input.resume.summary ?? null };
  const target = await lockTarget(tx, applicationId);
  if (target.state !== 'awaiting_review' && target.state !== 'approved')
    throw stateRefusal(target.state);
  const meta = await loadDraftMeta(tx, applicationId);
  if (meta === null) throw new AppError('not_found', 'no draft for this application yet');

  // One key, one action: an edit key may only repeat as the revise it wrote.
  const keyed = await eventWithClientKey(tx, applicationId, input.clientKey);
  if (keyed !== null && keyed.event !== 'revise') throw keyReused();
  // A repeat of the edit that wrote the current draft answers its result, not draft_changed.
  if (meta.lastClientKey === input.clientKey)
    return { version: meta.version, state: target.state as ReviewDraftSaved['state'] };
  if (input.baseVersion !== meta.version)
    throw conflict('The draft changed since you opened it', 'baseVersion', 'draft_changed');
  if (input.coverLetter !== undefined && !meta.hasCoverLetter)
    throw new AppError('invalid_request', 'There is no cover letter to edit', [
      { path: 'coverLetter', code: 'not_drafted' },
    ]);

  // The server decides (ADR-0029): facts and posting are loaded fresh in this transaction.
  const job = await loadApplicationTarget(tx, applicationId);
  const inputs = job?.jobId == null ? null : await loadTailoringInputs(tx, userId, job.jobId);
  if (inputs === null) throw new AppError('not_found', 'the posting for this application is gone');
  const provenance = buildProvenanceContext(inputs);
  const resume = withKinds(edited, inputs.roles);

  const details = editIssues(resume, input.coverLetter, inputs, provenance);
  if (details.length > 0)
    throw new AppError('invalid_request', 'The edit failed the provenance check', details);

  const version = await saveDraftEdit(tx, {
    applicationId,
    resume,
    ...(input.coverLetter === undefined ? {} : { coverLetter: input.coverLetter }),
    clientKey: input.clientKey,
  });
  const state =
    target.state === 'approved'
      ? await reviseApproved(tx, userId, applicationId, input.clientKey)
      : target.state;
  await writeAudit(tx, {
    userId,
    actor: user(userId),
    action: 'application.review.edit',
    target: { type: 'application', id: applicationId },
  });
  return { version, state: state as ReviewDraftSaved['state'] };
}

export async function reviewApproveCover(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<{ firstApprovalPending: false }> {
  const target = await lockTarget(tx, applicationId);
  const meta = await loadDraftMeta(tx, applicationId);
  if (meta === null || !meta.hasCoverLetter || target.profileId === null)
    throw conflict('There is no cover letter to approve', 'coverLetter', 'no_cover_letter');
  const before = await getCoverApproval(tx, target.profileId);
  if (before === 'profile_not_found') throw new AppError('not_found', 'profile not found');
  if (!(await approveCoverTemplate(tx, target.profileId)))
    throw new AppError('not_found', 'profile not found');
  // Idempotent: only the first approval is an event worth auditing.
  if (before === 'needed') {
    await writeAudit(tx, {
      userId,
      actor: user(userId),
      action: 'application.cover_template.approve',
      target: { type: 'application', id: applicationId },
    });
  }
  return { firstApprovalPending: false };
}

/** The first letter of a profile approved by the same press as the application (T-745). */
async function approveTemplateInPress(
  tx: Tx,
  userId: string,
  applicationId: string,
  profileId: string,
): Promise<void> {
  if (!(await approveCoverTemplate(tx, profileId)))
    throw new AppError('not_found', 'profile not found');
  await writeAudit(tx, {
    userId,
    actor: user(userId),
    action: 'application.cover_template.approve',
    target: { type: 'application', id: applicationId },
  });
}

interface ApproveInput {
  clientKey: string;
  draftVersion: number;
  approveCoverTemplate?: boolean | undefined;
  confirmEmployer?: boolean | undefined;
}

/**
 * T-998 AC 9: a job at the employer the person excluded (or may be) is approved by hand only after the
 * warning. Returns whether it is one, so the audit says so. The automatic send stays refused by the
 * send gate whatever is pressed here.
 */
async function employerNeedsConfirm(
  tx: Tx,
  userId: string,
  applicationId: string,
  confirmed: boolean | undefined,
): Promise<boolean> {
  const verdict = await loadApplicationEmployerVerdict(tx, userId, applicationId);
  const excluded = verdict === 'never' || verdict === 'uncertain';
  if (excluded && confirmed !== true)
    throw conflict(
      'This may be your current employer. Confirm to approve it',
      'employer',
      'employer_confirm_needed',
    );
  return excluded;
}

export async function reviewApprove(
  tx: Tx,
  userId: string,
  applicationId: string,
  input: ApproveInput,
): Promise<{ state: 'approved'; approvedAt: string }> {
  const target = await lockTarget(tx, applicationId);
  const keyed = await eventWithClientKey(tx, applicationId, input.clientKey);
  if (keyed !== null) {
    if (keyed.event !== 'approve' || keyed.actor !== user(userId)) throw keyReused();
    // AC 2: the same key again answers the stored result and writes nothing.
    return { state: 'approved', approvedAt: keyed.createdAt.toISOString() };
  }
  const meta = await loadDraftMeta(tx, applicationId);
  if (meta?.lastClientKey === input.clientKey) throw keyReused();

  // CO-16: nothing the scam score hides can be approved; a replayed key above still answers.
  await assertPostingNotFlagged(tx, applicationId);
  // The design's order (section 5.3): state, draft version, open needs-you, cover template.
  if (target.state !== 'awaiting_review') throw stateRefusal(target.state);
  if (meta === null) throw new AppError('not_found', 'no draft for this application yet');
  if (input.draftVersion !== meta.version)
    throw conflict('The draft changed since you opened it', 'draftVersion', 'draft_changed');
  const open = await openNeedsYouRefs(tx, applicationId);
  if (open.length > 0)
    throw new AppError(
      'conflict',
      'Some answers still need you',
      open.map((ref) => ({ path: ref, code: 'needs_you_open' })),
    );
  const excluded = await employerNeedsConfirm(tx, userId, applicationId, input.confirmEmployer);
  if (
    meta.hasCoverLetter &&
    target.profileId !== null &&
    (await getCoverApproval(tx, target.profileId)) === 'needed'
  ) {
    if (input.approveCoverTemplate !== true)
      throw conflict('Approve the cover letter first', 'coverLetter', 'cover_template_pending');
    // T-745: the one press. The draft version above is the letter the person saw; the template
    // approval and the transition below commit together or not at all.
    await approveTemplateInPress(tx, userId, applicationId, target.profileId);
  }

  try {
    await applyTransition(tx, {
      applicationId,
      event: 'approve',
      actor: user(userId),
      trace: trace(),
      clientKey: input.clientKey,
    });
  } catch (err) {
    mapRefusal(err);
  }
  await writeAudit(tx, {
    userId,
    actor: user(userId),
    action: excluded ? 'application.approve_excluded_employer' : 'application.approve',
    target: { type: 'application', id: applicationId },
  });
  return {
    state: 'approved',
    approvedAt: ((await approvedAt(tx, applicationId)) ?? new Date()).toISOString(),
  };
}

export async function reviewSkip(
  tx: Tx,
  userId: string,
  applicationId: string,
  input: { clientKey: string; reason: SkipReason },
): Promise<{ state: 'skipped' }> {
  await lockTarget(tx, applicationId);
  const meta = await loadDraftMeta(tx, applicationId);
  if (meta?.lastClientKey === input.clientKey) throw keyReused();
  let replayed = false;
  try {
    const r = await applyTransition(tx, {
      applicationId,
      event: 'skip',
      actor: user(userId),
      reason: input.reason,
      trace: trace(),
      clientKey: input.clientKey,
    });
    replayed = r.replayed;
  } catch (err) {
    mapRefusal(err);
  }
  if (!replayed) {
    await writeAudit(tx, {
      userId,
      actor: user(userId),
      action: 'application.skip',
      target: { type: 'application', id: applicationId },
      reason: 'user_request',
    });
  }
  return { state: 'skipped' };
}
