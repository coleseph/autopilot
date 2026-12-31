/**
 * What every in-app send shares (T-969 D1, D5): the inputs both paths prepare, and the writes of a send.
 * An automatic send (in-app-send.ts) and a person's own (in-app-person.ts) differ only in who checks
 * and who is named; what the employer receives and what is recorded come from this one function.
 */
import { createHash } from 'node:crypto';
import type { FileHandle, FillPlan, InAppGateDeps } from '@autopilot/ats-core';
import type { SharedCopyKeyService, UserKey, UserKeyring } from '@autopilot/crypto';
import { applyTransition, deliverInApp, type DataAccess, type Tx } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { copyFromPlan, type CopyResult } from './in-app-copy.js';
import type { InAppHead, PreparedCopy, SharedObjectWriter } from './in-app-prepare.js';
import { snapshotSubmittedApplication } from './snapshot.js';

export const WORKER = 'worker:in_app_delivery';

/**
 * The validator every generated claim of the draft passed (T-402). Raised with its rules, so that a
 * receipt says which rules the sent text met.
 */
const SEND_VALIDATOR_VERSION = 'provenance-1';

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

/** What was prepared no longer matches the application: the caller tries again from the start. */
export class SendInputsChangedError extends Error {
  constructor() {
    super('the application changed while its files were prepared');
    this.name = 'SendInputsChangedError';
  }
}

const digest = (json: string): string => createHash('sha256').update(json).digest('hex');

/** The same draft, names and contacts that were rendered, and the same receiver and form. */
export function unchanged(before: InAppHead, now: InAppHead): boolean {
  const key = (h: InAppHead) => JSON.stringify([h.orgId, h.formVersionId, h.name, h.inputs]);
  return key(before) === key(now);
}

export interface Sending {
  readonly deps: InAppSendDeps;
  readonly input: InAppSendInput;
  readonly at: Date;
  readonly head: InAppHead;
  readonly copy: PreparedCopy;
  readonly userKey: UserKey;
}

export function resumeHandle(copy: PreparedCopy): FileHandle | null {
  if (copy.resume === null) return null;
  const { fileName, mimeType, sizeBytes } = copy.resume;
  return { fileId: copy.copyId, name: fileName, mimeType, size: sizeBytes };
}

/** The copy, from the plan this transaction built. */
export function contentOf(s: Sending, plan: FillPlan): CopyResult {
  const { inputs, name, accountEmail, schema, formVersionId } = s.head;
  return copyFromPlan({
    schema,
    formVersionId,
    plan,
    sender: { name, email: inputs.email ?? accountEmail, phone: inputs.phone },
    resume: s.copy.resume,
  });
}

/** Who sends: the worker under the person's standing approval, or the person with this press. */
export type SentBy =
  { readonly kind: 'worker'; readonly approvalId: string } | { readonly kind: 'person' };

/** The writes of a send, all in the transaction that checked it. */
export async function deliver(
  tx: Tx,
  s: Sending,
  content: Extract<CopyResult, { ok: true }>,
  by: SentBy,
): Promise<string> {
  const { userId, applicationId } = s.input;
  const trace = currentOrigin();
  const actor = by.kind === 'person' ? (`user:${userId}` as const) : WORKER;
  const step = { applicationId, actor, trace } as const;
  await applyTransition(tx, {
    ...step,
    event: 'start_submit',
    ...(by.kind === 'worker' ? { reason: 'lane_policy' as const, approvalId: by.approvalId } : {}),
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
    actor: by.kind === 'person' ? 'user' : 'worker',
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
  return copyId;
}

