/**
 * Sending an application to an employer inside the app (T-969 part 3, docs/design/T-969.md sections 3
 * and 4). After the files are prepared, everything happens in one transaction: the last check, the
 * `start_submit` move, the employer's copy, the person's receipt, the record of what went out and the
 * `submit_succeeded` move. Before the commit the employer has nothing, so a failed attempt is simply
 * tried again; after it a rerun finds the application submitted and stops.
 *
 * - Lock order (T-956 D10): the person's approval row, then the application row.
 * - The gate is SubmitGate's `checkInApp`, on facts read in this same transaction.
 * - A refusal moves the application where the lane policy says: to tomorrow, skipped, or to the person's
 *   review, with an audit row and the reason codes. The delivery function in the database repeats its
 *   own rules last; its refusal rolls everything back and the application goes to review.
 * - No answer, name or file content is logged; the outcome holds codes and ids only.
 */
import { createHash } from 'node:crypto';
import {
  autoPreflight,
  createInAppGate,
  laneFormFacts,
  type FileHandle,
  type FillPlan,
  type InAppGateDeps,
} from '@autopilot/ats-core';
import { sendStageMove, type Placement, type SendCoverage } from '@autopilot/core';
import type { SharedCopyKeyService, UserKey, UserKeyring } from '@autopilot/crypto';
import {
  anySwitchOn,
  applyTransition,
  deliverInApp,
  DeliveryRefusedError,
  loadSubmitFacts,
  sendRouteAllows,
  type DataAccess,
  type SubmitFacts,
  type Tx,
} from '@autopilot/db';
import { checkSendCover } from '@autopilot/intents';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import { copyFromPlan, type CopyResult } from './in-app-copy.js';
import {
  loadInAppHead,
  prepareCopy,
  type HoldCode,
  type InAppHead,
  type PreparedCopy,
  type SharedObjectWriter,
} from './in-app-prepare.js';
import { planWithContext } from './plan.js';
import { applySendMove, placeSend } from './send-check.js';
import { snapshotSubmittedApplication } from './snapshot.js';

const WORKER = 'worker:in_app_delivery';
const AUDITOR = 'system:in_app_delivery';
const TO_REVIEW = { kind: 'move', event: 'demote_lane', reason: 'lane_policy' } as const;
/**
 * The validator every generated claim of the draft passed (T-402). Raised with its rules, so that a
 * receipt says which rules the sent text met.
 */
export const SEND_VALIDATOR_VERSION = 'provenance-1';

export interface InAppSendDeps {
  readonly data: Pick<DataAccess, 'withUserTx'>;
  readonly keys: Pick<UserKeyring, 'get'>;
  readonly copyKeys: Pick<SharedCopyKeyService, 'create'>;
  readonly store: SharedObjectWriter;
  readonly deployment?: InAppGateDeps['deployment'];
  readonly logger?: InAppGateDeps['logger'];
  readonly now?: () => Date;
}

export interface InAppSendInput {
  readonly userId: string;
  readonly applicationId: string;
}

export type InAppSendOutcome =
  | { readonly kind: 'sent'; readonly copyId: string }
  /** Already sent, moved by the person, or waiting for its day. */
  | { readonly kind: 'not_ready'; readonly state: string | null }
  | {
      readonly kind: 'held';
      readonly move: 'demote_lane' | 'defer_send' | 'skip';
      readonly code: string;
    };

/** What was prepared no longer matches the application: the caller tries again from the start. */
export class SendInputsChangedError extends Error {
  constructor() {
    super('the application changed while its files were prepared');
    this.name = 'SendInputsChangedError';
  }
}

type Move = Parameters<typeof applySendMove>[3];

async function moveAway(
  tx: Tx,
  input: InAppSendInput,
  move: Move,
  code: string,
  reasons?: readonly string[],
): Promise<InAppSendOutcome> {
  await applySendMove(tx, input.applicationId, WORKER, move, reasons);
  await writeAudit(tx, {
    userId: input.userId,
    actor: AUDITOR,
    action: 'application.send_refused',
    target: { type: 'application', id: input.applicationId },
    reason: 'policy',
  });
  return { kind: 'held', move: move.event, code };
}

/** Puts an application that cannot be sent into the person's review; nothing when it moved meanwhile. */
export async function holdInAppSend(
  deps: Pick<InAppSendDeps, 'data'>,
  input: InAppSendInput,
  code: HoldCode,
): Promise<InAppSendOutcome> {
  return deps.data.withUserTx(input.userId, async (tx) => {
    const facts = await loadSubmitFacts(tx, input.userId, input.applicationId);
    if (facts?.state !== 'auto_ready') return { kind: 'not_ready', state: facts?.state ?? null };
    return moveAway(tx, input, TO_REVIEW, code);
  });
}

const digest = (json: string): string => createHash('sha256').update(json).digest('hex');

/** The same draft, names and contacts that were rendered, and the same receiver and form. */
function unchanged(before: InAppHead, now: InAppHead): boolean {
  const key = (h: InAppHead) => JSON.stringify([h.orgId, h.formVersionId, h.name, h.inputs]);
  return key(before) === key(now);
}

interface Sending {
  readonly deps: InAppSendDeps;
  readonly input: InAppSendInput;
  readonly at: Date;
  readonly head: InAppHead;
  readonly copy: PreparedCopy;
  readonly userKey: UserKey;
}

interface Checked {
  readonly placement: Placement;
  readonly allowed: { readonly ok: true } | { readonly ok: false; readonly code: string };
  readonly plan: FillPlan | null;
}

function resumeHandle(copy: PreparedCopy): FileHandle | null {
  if (copy.resume === null) return null;
  const { fileName, mimeType, sizeBytes } = copy.resume;
  return { fileId: copy.copyId, name: fileName, mimeType, size: sizeBytes };
}

/** The lane policy and the gate, on what this transaction reads. */
async function check(
  tx: Tx,
  s: Sending,
  facts: SubmitFacts,
  cover: SendCoverage,
): Promise<Checked> {
  const { userId, applicationId } = s.input;
  const { schema, applyUrl, recipient } = s.head;
  const route = await sendRouteAllows(tx, 'autopilot', 'in_app');
  const { plan, ctx } = await planWithContext(tx, userId, applicationId, schema, s.userKey, {
    resume: resumeHandle(s.copy),
    withoutS3: true,
  });
  // Every published version of an in-app form is fixed and compiled by us: there is no page to confirm.
  const pre = autoPreflight(schema, ctx, plan, { useDraftedAnswers: false, schemaConfirmed: true });
  const placement = await placeSend(tx, {
    userId,
    applicationId,
    at: s.at,
    target: { ats: 'autopilot', applyUrl },
    facts,
    cover,
    routeOpen: route.allowed,
    form: laneFormFacts(schema, ctx, plan),
    readyAdapters: new Set(),
    allowFixtureHosts: false,
  });
  const { deployment, logger } = s.deps;
  const decision = await createInAppGate({
    recipient: () => Promise.resolve(recipient),
    autoKilled: () => anySwitchOn(tx, ['auto.kill']),
    routeOpen: () => Promise.resolve(route.allowed),
    approvalCheck: () => Promise.resolve(cover),
    laneRecheck: () =>
      Promise.resolve({
        lane: placement.outcome === 'send' ? 'auto' : 'one_tap',
        policyVersion: placement.policyVersion,
      }),
    ...(deployment === undefined ? {} : { deployment }),
    ...(logger === undefined ? {} : { logger }),
  }).checkInApp({
    applicationId,
    orgId: s.head.orgId,
    jobId: s.head.employerJobId,
    traceId: currentOrigin().traceId,
  });
  if (!decision.allowed)
    return { placement, plan: null, allowed: { ok: false, code: decision.reason } };
  if (!pre.ok)
    return { placement, plan: null, allowed: { ok: false, code: pre.reasons[0] ?? 'preflight' } };
  return { placement, plan: pre.plan, allowed: { ok: true } };
}

const KILLED: ReadonlySet<string> = new Set(['kill_switch_on', 'kill_switch_unreadable']);

/** Moves an application the check refused to where the lane policy puts it. */
async function refuse(tx: Tx, s: Sending, c: Checked, code: string): Promise<InAppSendOutcome> {
  const move = sendStageMove(c.placement);
  // The emergency stop always means the person's review: it says nothing about this application.
  if (move.kind === 'send' || KILLED.has(code)) return moveAway(tx, s.input, TO_REVIEW, code);
  const reasons = c.placement.reasons.map((r) => r.code);
  return moveAway(tx, s.input, move, code, reasons);
}

/** The writes of a send, all in the transaction that checked it. */
async function deliver(
  tx: Tx,
  s: Sending,
  content: Extract<CopyResult, { ok: true }>,
  approvalId: string,
): Promise<InAppSendOutcome> {
  const { userId, applicationId } = s.input;
  const trace = currentOrigin();
  const step = { applicationId, actor: WORKER, trace } as const;
  await applyTransition(tx, {
    ...step,
    event: 'start_submit',
    reason: 'lane_policy',
    approvalId,
  });
  const json = JSON.stringify(content.payload);
  const copyId = await deliverInApp(tx, {
    userId,
    applicationId,
    copyId: s.copy.copyId,
    formVersionId: s.head.formVersionId,
    candidateName: content.payload.candidate.displayName,
    encPayload: s.copy.key.sealPayload(json),
    payloadDigest: digest(json),
    wrappedKey: s.copy.wrapped,
    fileKeys: content.payload.resume === null ? [] : s.copy.fileKeys,
    sharedFields: content.sharedFields,
    draftVersion: s.head.inputs.draftVersion,
    validatorVersion: SEND_VALIDATOR_VERSION,
    actor: 'worker',
    traceId: trace.traceId,
  });
  const { formSchemaId } = s.head;
  await snapshotSubmittedApplication(
    tx,
    userId,
    applicationId,
    formSchemaId,
    s.userKey,
    content.sent,
  );
  await applyTransition(tx, { ...step, event: 'submit_succeeded' });
  return { kind: 'sent', copyId };
}

async function sendInTx(tx: Tx, s: Sending): Promise<InAppSendOutcome> {
  const { userId, applicationId } = s.input;
  // Lock order: the approval row first, then the application row.
  const cover = await checkSendCover(tx, userId, applicationId, s.at);
  const facts = await loadSubmitFacts(tx, userId, applicationId);
  if (facts?.state !== 'auto_ready') return { kind: 'not_ready', state: facts?.state ?? null };
  const now = await loadInAppHead(tx, userId, applicationId);
  if (now.kind === 'not_ready') return now;
  if (now.kind === 'hold') return moveAway(tx, s.input, TO_REVIEW, now.code);
  if (!unchanged(s.head, now.head)) throw new SendInputsChangedError();
  const sending = { ...s, head: now.head };
  const c = await check(tx, sending, facts, cover);
  if (!c.allowed.ok) return refuse(tx, sending, c, c.allowed.code);
  // The gate allows nothing without cover and a plan; this keeps it true whatever the rules become.
  if (c.plan === null || !cover.covered) return refuse(tx, sending, c, 'approval_not_covered');
  const { inputs, name, accountEmail } = now.head;
  const content = copyFromPlan({
    schema: now.head.schema,
    formVersionId: now.head.formVersionId,
    plan: c.plan,
    sender: { name, email: inputs.email ?? accountEmail, phone: inputs.phone },
    resume: s.copy.resume,
  });
  if (!content.ok) return refuse(tx, sending, c, content.reason);
  return deliver(tx, sending, content, cover.approvalId);
}

/**
 * One attempt to send one automatic in-app application. Safe to run again after any failure: it throws only
 * when nothing was committed.
 */
export async function sendInApp(
  deps: InAppSendDeps,
  input: InAppSendInput,
): Promise<InAppSendOutcome> {
  const { userId, applicationId } = input;
  const read = await deps.data.withUserTx(userId, (tx) => loadInAppHead(tx, userId, applicationId));
  if (read.kind === 'not_ready') return read;
  if (read.kind === 'hold') return holdInAppSend(deps, input, read.code);
  const userKey = await deps.keys.get(userId);
  const copy = await prepareCopy(deps, read.head);
  if (copy === null) return holdInAppSend(deps, input, 'resume_not_rendered');
  const at = (deps.now ?? (() => new Date()))();
  try {
    return await deps.data.withUserTx(userId, (tx) =>
      sendInTx(tx, { deps, input, at, head: read.head, copy, userKey }),
    );
  } catch (err) {
    // The database refused the copy, so nothing of this attempt was kept.
    if (err instanceof DeliveryRefusedError) return await holdInAppSend(deps, input, err.refusal);
    throw err;
  } finally {
    copy.key.destroy();
  }
}
