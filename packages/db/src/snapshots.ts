/**
 * Application snapshots and artifact history (T-411). Callers use `withUserTx` (RLS), or
 * `withSystemTx` with a user-subject scope from a worker, and get the user's data key from the
 * keyring *before* the transaction (KMS is I/O).
 *
 * - An artifact is one rendered file (resume or cover letter) with its content hash and the fact
 *   ids it cites. Recording the same (application, kind, hash) twice returns the same row;
 *   artifacts are never edited (migration 0026).
 * - A snapshot is the immutable record of exactly what was submitted. Answers are S3-capable, so
 *   they are stored only as one encrypted blob (`enc_answers`). `answers_digest` is a keyed HMAC
 *   (derived from the user's key) of the answers with every sensitive value left out.
 * - A row cannot move into `submitted` without its snapshot (deferred trigger, migration 0026);
 *   `applyTransition` also checks first so the caller gets a typed error.
 * - An undone observed submit (T-408) voids nothing, because snapshots are append-only. The next
 *   submit is a new attempt (1 + the application's `undo_observed_submit` events) with its own
 *   snapshot; the undone one stays as history, and every reader and guard uses the current attempt
 *   (migration 0041).
 */
import { selfIdQuestion } from '@autopilot/core';
import type { UserKey } from '@autopilot/crypto';
import { uuidv7 } from '@autopilot/crypto';
import { and, count, desc, eq, inArray } from 'drizzle-orm';
import { decryptField, encryptField } from './codecs/encrypted.js';
import {
  applicationEvents,
  applicationSnapshots,
  applications,
  artifacts,
} from './schema/applying.js';
import { files } from './schema/storage.js';
import type { Tx } from './tx.js';

export type ArtifactKind = 'resume' | 'cover_letter';

export interface ArtifactInput {
  readonly userId: string;
  readonly applicationId: string;
  readonly kind: ArtifactKind;
  /** sha256 hex of the rendered file (T-402). */
  readonly contentSha256: string;
  readonly fileId?: string | null;
  readonly factIds: readonly string[];
  readonly promptVersion?: string | null;
  /** Issue codes and paths only, never text. */
  readonly validatorReport?: unknown;
}

const SHA256 = /^[0-9a-f]{64}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Foreign keys ignore RLS, so every reference a caller names is checked against the caller's own rows. */
async function assertOwnApplication(tx: Tx, userId: string, applicationId: string): Promise<void> {
  const [row] = await tx
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (row === undefined) throw new InvalidSnapshotReferenceError();
}

export async function recordArtifact(tx: Tx, input: ArtifactInput): Promise<string> {
  if (!SHA256.test(input.contentSha256)) throw new Error('contentSha256 must be 64 hex digits');
  if (!input.factIds.every((id) => UUID.test(id))) throw new Error('fact ids must be uuids');
  await assertOwnApplication(tx, input.userId, input.applicationId);
  if (input.fileId !== undefined && input.fileId !== null) {
    const [file] = await tx
      .select({ id: files.id })
      .from(files)
      .where(and(eq(files.id, input.fileId), eq(files.userId, input.userId)))
      .limit(1);
    if (file === undefined) throw new InvalidSnapshotReferenceError();
  }
  await tx
    .insert(artifacts)
    .values({
      userId: input.userId,
      applicationId: input.applicationId,
      kind: input.kind,
      fileId: input.fileId ?? null,
      contentSha256: input.contentSha256,
      factIds: [...input.factIds],
      promptVersion: input.promptVersion ?? null,
      validatorReport: input.validatorReport ?? null,
    })
    .onConflictDoNothing();
  const [row] = await tx
    .select({ id: artifacts.id })
    .from(artifacts)
    .where(
      and(
        eq(artifacts.applicationId, input.applicationId),
        eq(artifacts.kind, input.kind),
        eq(artifacts.contentSha256, input.contentSha256),
      ),
    )
    .limit(1);
  if (row === undefined) throw new Error('artifact insert returned no row');
  return row.id;
}

/** One answer as it was sent. Stored only inside the encrypted blob. */
export interface SnapshotAnswer {
  readonly fieldSignature: string;
  readonly intentKey: string | null;
  readonly value: string | null;
  readonly answerRef: string | null;
  readonly factIds: readonly string[];
  /** True for S3 intents (EEO, disability, veteran and similar): left out of the digest. */
  readonly sensitive: boolean;
}

export interface SnapshotInput {
  readonly userId: string;
  readonly applicationId: string;
  readonly resumeArtifactId: string | null;
  readonly coverArtifactId: string | null;
  readonly formSchemaId: string | null;
  readonly answers: readonly SnapshotAnswer[];
  readonly submittedAt: Date;
  readonly key: UserKey;
}

/** The attempt a snapshot taken now belongs to: 1 + the number of undone observed submits. */
export async function currentAttempt(tx: Tx, applicationId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(applicationEvents)
    .where(
      and(
        eq(applicationEvents.applicationId, applicationId),
        eq(applicationEvents.event, 'undo_observed_submit'),
      ),
    );
  return 1 + (row?.n ?? 0);
}

export const snapshotRef = (userId: string, rowId: string) =>
  ({ userId, table: 'application_snapshots', column: 'enc_answers', rowId }) as const;

/** Sensitive when the caller says so or the intent is a self-ID (EEO, disability, veteran) question. */
const isSensitive = (a: SnapshotAnswer): boolean =>
  a.sensitive || (a.intentKey !== null && selfIdQuestion(a.intentKey) !== undefined);

export const DIGEST_LABEL = 'application_snapshots.answers_digest';

/**
 * Keyed digest of the answers (HMAC under a key derived from the user's DEK). Sensitive values
 * contribute only their field signature, and the key means no one without it, the analytics role
 * included, can confirm a guessed answer set by hashing it.
 */
export function answersDigest(key: UserKey, answers: readonly SnapshotAnswer[]): string {
  const rows = [...answers]
    .sort((a, b) =>
      a.fieldSignature < b.fieldSignature ? -1 : a.fieldSignature > b.fieldSignature ? 1 : 0,
    )
    .map((a) =>
      isSensitive(a)
        ? [a.fieldSignature, 'sensitive']
        : [a.fieldSignature, a.intentKey, a.value, a.answerRef, [...a.factIds].sort()],
    );
  return key.hmac(DIGEST_LABEL, JSON.stringify(rows));
}

export interface SnapshotMeta {
  readonly id: string;
  readonly applicationId: string;
  readonly resumeArtifactId: string | null;
  readonly coverArtifactId: string | null;
  readonly formSchemaId: string | null;
  readonly answersDigest: string;
  readonly submittedAt: Date | null;
  readonly attempt: number;
  readonly created: boolean;
}

/**
 * Writes the snapshot of the application's current attempt. A second call in the same attempt
 * returns the first (the unique index and the immutability trigger mean it can never change), so a
 * retried submit step is safe. After an undo, the next call records a new attempt.
 */
export async function createSnapshot(tx: Tx, input: SnapshotInput): Promise<SnapshotMeta> {
  await assertOwnApplication(tx, input.userId, input.applicationId);
  const refs = [input.resumeArtifactId, input.coverArtifactId].filter(
    (x): x is string => x !== null,
  );
  if (refs.length > 0) {
    const own = await tx
      .select({ id: artifacts.id })
      .from(artifacts)
      .where(and(inArray(artifacts.id, refs), eq(artifacts.applicationId, input.applicationId)));
    if (own.length !== new Set(refs).size) throw new InvalidSnapshotReferenceError();
  }
  const attempt = await currentAttempt(tx, input.applicationId);
  const id = uuidv7();
  const enc = encryptField(input.key, snapshotRef(input.userId, id), input.answers);
  const inserted = await tx
    .insert(applicationSnapshots)
    .values({
      id,
      userId: input.userId,
      applicationId: input.applicationId,
      resumeArtifactId: input.resumeArtifactId,
      coverArtifactId: input.coverArtifactId,
      formSchemaId: input.formSchemaId,
      encAnswers: enc,
      answersDigest: answersDigest(input.key, input.answers),
      submittedAt: input.submittedAt,
      attempt,
    })
    .onConflictDoNothing()
    .returning({ id: applicationSnapshots.id });
  const meta = await readSnapshotMeta(tx, input.applicationId);
  if (meta === null) throw new Error('snapshot insert returned no row');
  return { ...meta, created: inserted.length > 0 };
}

const metaCols = {
  id: applicationSnapshots.id,
  applicationId: applicationSnapshots.applicationId,
  resumeArtifactId: applicationSnapshots.resumeArtifactId,
  coverArtifactId: applicationSnapshots.coverArtifactId,
  formSchemaId: applicationSnapshots.formSchemaId,
  answersDigest: applicationSnapshots.answersDigest,
  submittedAt: applicationSnapshots.submittedAt,
  attempt: applicationSnapshots.attempt,
};

export async function readSnapshotMeta(
  tx: Tx,
  applicationId: string,
): Promise<Omit<SnapshotMeta, 'created'> | null> {
  const [row] = await tx
    .select(metaCols)
    .from(applicationSnapshots)
    .where(eq(applicationSnapshots.applicationId, applicationId))
    .orderBy(desc(applicationSnapshots.attempt))
    .limit(1);
  return row ?? null;
}

/** The latest snapshot, which is what was sent unless the submit was undone since. */
export async function hasSnapshot(tx: Tx, applicationId: string): Promise<boolean> {
  const meta = await readSnapshotMeta(tx, applicationId);
  return meta !== null && meta.attempt === (await currentAttempt(tx, applicationId));
}

export interface ArtifactView {
  readonly id: string;
  readonly kind: ArtifactKind;
  readonly contentSha256: string;
  readonly factIds: readonly string[];
  readonly promptVersion: string | null;
  readonly createdAt: Date;
}

/** Every artifact recorded for an application, oldest first: the draft history. */
export async function listArtifacts(tx: Tx, applicationId: string): Promise<ArtifactView[]> {
  const rows = await tx
    .select({
      id: artifacts.id,
      kind: artifacts.kind,
      contentSha256: artifacts.contentSha256,
      factIds: artifacts.factIds,
      promptVersion: artifacts.promptVersion,
      createdAt: artifacts.createdAt,
    })
    .from(artifacts)
    .where(eq(artifacts.applicationId, applicationId))
    .orderBy(artifacts.createdAt, artifacts.id);
  return rows.map((r) => ({ ...r, kind: r.kind as ArtifactKind, factIds: r.factIds ?? [] }));
}

/** Decrypts the submitted answers. The caller audits the view and has passed any step-up. */
export async function readSnapshotAnswers(
  tx: Tx,
  userId: string,
  applicationId: string,
  key: UserKey,
): Promise<SnapshotAnswer[] | null> {
  const [row] = await tx
    .select({ id: applicationSnapshots.id, enc: applicationSnapshots.encAnswers })
    .from(applicationSnapshots)
    .where(eq(applicationSnapshots.applicationId, applicationId))
    .orderBy(desc(applicationSnapshots.attempt))
    .limit(1);
  if (row === undefined) return null;
  return decryptField<SnapshotAnswer[]>(key, snapshotRef(userId, row.id), row.enc);
}

export class SnapshotRequiredError extends Error {
  constructor(readonly applicationId: string) {
    super(`application ${applicationId} cannot be submitted without a snapshot`);
    this.name = 'SnapshotRequiredError';
  }
}

export class InvalidSnapshotReferenceError extends Error {
  constructor() {
    super('snapshot or artifact names an application or artifact that is not the caller’s');
    this.name = 'InvalidSnapshotReferenceError';
  }
}
