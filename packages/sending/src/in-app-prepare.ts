/**
 * What an in-app send does before its transaction (T-969 section 3, step 3): it reads who receives, renders
 * the resume the person approved, asks KMS for the copy's own key and stores the encrypted file. No
 * lock is held meanwhile, and nothing the employer can read exists yet.
 *
 * - Every attempt has a copy id of its own, and each object lives under it, so two attempts never touch
 *   the same object and a committed copy names only its own (condition 9). What an attempt leaves behind
 *   when it does not commit is swept later.
 * - The resume is always the one our renderer makes from the stored draft. The renderer writes no
 *   producer, no creator and no time, so the file does not say how or when it was made (condition 14),
 *   and an old upload is never sent in its place.
 */
import { randomUUID } from 'node:crypto';
import { FormSchemaSchema, type FormSchema } from '@autopilot/ats-core';
import type { SharedFile } from '@autopilot/contracts';
import type { TailoredResume } from '@autopilot/core';
import { sharedObjectKey, type SharedCopyKey, type SharedCopyKeyService } from '@autopilot/crypto';
import {
  inAppRecipient,
  loadAutoApplication,
  loadRefRows,
  loadResumeRenderInputs,
  type AutoApplication,
  type InAppRecipientRow,
  type ResumeRenderInputs,
  type Tx,
} from '@autopilot/db';
import { RenderRefusedError, renderResume } from '@autopilot/documents';
import { nativeFormHash } from '@autopilot/intents/employer';
import { asksForResume } from './in-app-copy.js';

export type HoldCode =
  'not_in_app' | 'no_draft' | 'no_name' | 'resume_not_rendered' | 'form_changed' | (string & {});

export interface InAppHead {
  readonly orgId: string;
  readonly employerJobId: string;
  readonly formVersionId: string;
  readonly formSchemaId: string | null;
  readonly schema: FormSchema;
  readonly recipient: InAppRecipientRow;
  readonly inputs: ResumeRenderInputs;
  readonly name: string;
  readonly applyUrl: string;
  readonly accountEmail: string | null;
  /** Another copy of this role was already sent. */
  readonly roleSent: boolean;
}

type HeadResult =
  | { readonly kind: 'ready'; readonly head: InAppHead }
  /** Another state, another lane, or a send that waits for its day: nothing to do now. */
  | { readonly kind: 'not_ready'; readonly state: string | null }
  | { readonly kind: 'hold'; readonly code: HoldCode };

const hold = (code: HoldCode): HeadResult => ({ kind: 'hold', code });

/** An application the worker may send now. */
const automatic = (app: AutoApplication): boolean =>
  app.state === 'auto_ready' && app.lane === 'auto' && !app.waiting;

/** Everything about one application that decides what would be sent, read in the caller's transaction. */
export async function loadInAppHead(
  tx: Tx,
  userId: string,
  applicationId: string,
  ready: (app: AutoApplication) => boolean = automatic,
): Promise<HeadResult> {
  const app = await loadAutoApplication(tx, userId, applicationId);
  if (app === null || !ready(app)) return { kind: 'not_ready', state: app?.state ?? null };
  const recipient = await inAppRecipient(tx, applicationId);
  if (recipient?.formVersionId == null) return hold('not_in_app');
  // Condition 7: the answers belong to exactly the form that is live now, by its content.
  const schema = FormSchemaSchema.safeParse(app.schema);
  if (
    !schema.success ||
    schema.data.ats !== 'autopilot' ||
    nativeFormHash(schema.data) !== recipient.formHash
  )
    return hold('form_changed');
  const inputs = await loadResumeRenderInputs(tx, applicationId);
  if (inputs === null) return hold('no_draft');
  if (inputs.name === null) return hold('no_name');
  const [account] = await loadRefRows(tx, userId, ['account:email']);
  return {
    kind: 'ready',
    head: {
      orgId: recipient.orgId,
      employerJobId: recipient.employerJobId,
      formVersionId: recipient.formVersionId,
      formSchemaId: app.formSchemaId,
      schema: schema.data,
      recipient,
      inputs,
      name: inputs.name,
      applyUrl: app.url ?? '',
      roleSent: app.roleSent,
      accountEmail: typeof account?.value === 'string' ? account.value : null,
    },
  };
}

/** Writes one encrypted object under `shared/`. Nothing else is ever written through it. */
export interface SharedObjectWriter {
  put(objectKey: string, sealed: Uint8Array): Promise<void>;
}

export interface PreparedCopy {
  readonly copyId: string;
  readonly key: SharedCopyKey;
  readonly wrapped: Uint8Array;
  readonly resume: SharedFile | null;
  readonly fileKeys: readonly string[];
}

type Rendered = { readonly file: SharedFile; readonly bytes: Uint8Array };

/** null when the renderer refuses this draft: the person looks at it. */
function render(head: InAppHead): Rendered | null {
  try {
    const { pdf } = renderResume(
      { name: head.name, contact: head.inputs.contact },
      head.inputs.resume as TailoredResume,
    );
    return {
      bytes: pdf.bytes,
      file: { fileName: 'resume.pdf', mimeType: 'application/pdf', sizeBytes: pdf.bytes.length },
    };
  } catch (err) {
    if (err instanceof RenderRefusedError) return null;
    throw err;
  }
}

/** null when the resume cannot be rendered. */
export async function prepareCopy(
  deps: {
    readonly copyKeys: Pick<SharedCopyKeyService, 'create'>;
    readonly store: SharedObjectWriter;
  },
  head: InAppHead,
): Promise<PreparedCopy | null> {
  const rendered = asksForResume(head.schema) ? render(head) : undefined;
  if (rendered === null) return null;
  const copyId = randomUUID();
  const { key, wrapped } = await deps.copyKeys.create(head.orgId, copyId);
  if (rendered === undefined) return { copyId, key, wrapped, resume: null, fileKeys: [] };
  const fileId = randomUUID();
  const objectKey = sharedObjectKey(head.orgId, copyId, fileId);
  try {
    await deps.store.put(objectKey, key.sealFile(fileId, rendered.bytes));
  } catch (err) {
    key.destroy();
    throw err;
  }
  return { copyId, key, wrapped, resume: rendered.file, fileKeys: [objectKey] };
}
