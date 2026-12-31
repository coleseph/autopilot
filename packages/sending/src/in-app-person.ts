/**
 * A person sends their own application to an employer inside the app, with one press (T-969 D5). It is
 * the same delivery as an automatic one (in-app-deliver.ts), with the person as the actor:
 *
 * - the caller's `approve` runs first in the send transaction, so approving and sending commit together,
 *   or neither does and the application stays in the person's review;
 * - the gate is `createInAppPersonGate`: outside production only a test organisation can receive. The
 *   delivery function in the database repeats that rule, and refuses a job that closed, a changed form
 *   and a company that is not verified;
 * - the press covers the form version and the draft the person saw. Anything else refuses, with a code
 *   the screen turns into words;
 * - a required question without an answer refuses. Self-ID answers are never opened here (D12).
 */
import { createInAppPersonGate } from '@autopilot/ats-core';
import {
  approvalIsCurrent,
  DeliveryRefusedError,
  type DeliveryRefusal,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import type { CopyResult } from './in-app-copy.js';
import {
  contentOf,
  deliver,
  resumeHandle,
  unchanged,
  type InAppSendDeps,
  type InAppSendInput,
  type Sending,
} from './in-app-deliver.js';
import { loadInAppHead, prepareCopy, type InAppHead } from './in-app-prepare.js';
import { planWithContext } from './plan.js';

export interface PersonSendInput extends InAppSendInput {
  /** The form version on the screen the person pressed Send on. */
  readonly formVersionId: string;
}

export type PersonSendRefusal =
  | DeliveryRefusal
  | Extract<CopyResult, { ok: false }>['reason']
  | 'not_in_app'
  | 'no_draft'
  | 'no_name'
  | 'resume_not_rendered'
  | 'already_applied'
  | 'changed_meanwhile'
  | 'answers_missing'
  | 'not_approved';

export type PersonSendOutcome =
  | { readonly kind: 'sent'; readonly copyId: string }
  /** Not in the person's review any more; `submitted` means an earlier press already sent it. */
  | { readonly kind: 'not_ready'; readonly state: string | null }
  | { readonly kind: 'refused'; readonly code: PersonSendRefusal };

/** Rolls the approval and everything after it back. */
class RefusedError extends Error {
  constructor(readonly outcome: Exclude<PersonSendOutcome, { kind: 'sent' }>) {
    super('the send was refused');
    this.name = 'RefusedError';
  }
}

const refused = (code: PersonSendRefusal): RefusedError =>
  new RefusedError({ kind: 'refused', code });

/** The head the person may send, or the reason they may not. */
async function headFor(tx: Tx, input: PersonSendInput, state: string): Promise<InAppHead> {
  const { userId, applicationId } = input;
  const read = await loadInAppHead(tx, userId, applicationId, (app) => app.state === state);
  if (read.kind === 'not_ready') throw new RefusedError(read);
  if (read.kind === 'hold') throw refused(read.code as PersonSendRefusal);
  if (read.head.roleSent) throw refused('already_applied');
  if (read.head.formVersionId !== input.formVersionId) throw refused('form_changed');
  return read.head;
}

async function checkGate(tx: Tx, s: Sending): Promise<void> {
  const { deployment, logger } = s.deps;
  const decision = await createInAppPersonGate({
    recipient: () => Promise.resolve(s.head.recipient),
    personApproved: (id) => approvalIsCurrent(tx, id),
    ...(deployment === undefined ? {} : { deployment }),
    ...(logger === undefined ? {} : { logger }),
  }).checkInApp({
    applicationId: s.input.applicationId,
    orgId: s.head.orgId,
    jobId: s.head.employerJobId,
    traceId: currentOrigin().traceId,
  });
  if (decision.allowed) return;
  const { reason } = decision;
  throw refused(
    reason === 'org_not_test_outside_prod' || reason === 'test_org_needs_owner'
      ? reason
      : 'not_approved',
  );
}

async function sendInTx(
  tx: Tx,
  s: Sending,
  input: PersonSendInput,
  approve: (tx: Tx) => Promise<unknown>,
): Promise<string> {
  await approve(tx);
  const head = await headFor(tx, input, 'approved');
  if (!unchanged(s.head, head)) throw refused('changed_meanwhile');
  const sending = { ...s, head };
  await checkGate(tx, sending);
  const { userId, applicationId } = input;
  const { plan } = await planWithContext(tx, userId, applicationId, head.schema, s.userKey, {
    resume: resumeHandle(s.copy),
    withoutS3: true,
  });
  if (!plan.complete) throw refused('answers_missing');
  const content = contentOf(sending, plan);
  if (!content.ok) throw refused(content.reason);
  return deliver(tx, sending, content, { kind: 'person' });
}

/**
 * One press of Send. `approve` is the review's own approval, run in the send transaction; what it throws
 * reaches the caller and nothing is kept. The same press may be repeated: it never sends twice.
 */
export async function sendInAppByPerson(
  deps: InAppSendDeps,
  input: PersonSendInput,
  approve: (tx: Tx) => Promise<unknown>,
): Promise<PersonSendOutcome> {
  const { userId } = input;
  try {
    const head = await deps.data.withUserTx(userId, (tx) => headFor(tx, input, 'awaiting_review'));
    const userKey = await deps.keys.get(userId);
    const copy = await prepareCopy(deps, head);
    if (copy === null) throw refused('resume_not_rendered');
    const at = (deps.now ?? (() => new Date()))();
    try {
      const copyId = await deps.data.withUserTx(userId, (tx) =>
        sendInTx(tx, { deps, input, at, head, copy, userKey }, input, approve),
      );
      return { kind: 'sent', copyId };
    } finally {
      copy.key.destroy();
    }
  } catch (err) {
    if (err instanceof RefusedError) return err.outcome;
    // The database refused the copy, so nothing of this press was kept.
    if (err instanceof DeliveryRefusedError) return { kind: 'refused', code: err.refusal };
    throw err;
  }
}
