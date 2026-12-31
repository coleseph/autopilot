/**
 * The database half of sending an application to an employer in the app (T-969 part 2,
 * docs/design/T-969.md sections 4 to 7). The functions of migration 0148 do the checking and the
 * writing; this file only calls them and audits on the candidate's side.
 *
 * - `deliverInApp` runs in the transaction that applied `start_submit`, before `submit_succeeded`. Every
 *   refusal throws, so the caller's transaction rolls back and the employer has nothing.
 * - `closeSharedCopy` is called by `applyTransition` for every withdrawal.
 */
import { sql } from 'drizzle-orm';
import { auditEvents } from './schema/platform.js';
import type { Tx } from './tx.js';

/** The employer's half: the list, one application, the terms. */
export * from './employer-applications.js';

/** The rules `app_deliver_in_app` refuses with, as the exception's message. */
export const DELIVERY_REFUSALS = [
  'application_not_found',
  'already_delivered',
  'send_not_started',
  'job_not_listed',
  'form_changed',
  'org_not_verified',
  'org_not_test_outside_prod',
  'test_org_needs_owner',
  'file_key_not_of_this_copy',
] as const;
export type DeliveryRefusal = (typeof DELIVERY_REFUSALS)[number];

export class DeliveryRefusedError extends Error {
  constructor(readonly refusal: DeliveryRefusal) {
    super(`in-app delivery refused: ${refusal}`);
    this.name = 'DeliveryRefusedError';
  }
}

export interface InAppDelivery {
  readonly userId: string;
  readonly applicationId: string;
  /** A random (v4) id: a time-ordered one would tell the employer when the application was sent. */
  readonly copyId: string;
  readonly formVersionId: string;
  readonly candidateName: string;
  /** `SharedApplicationPayload` as JSON, encrypted under the copy's data key. */
  readonly encPayload: Uint8Array;
  /** SHA-256 of the plain payload, lower-case hex: how a retry is recognised. */
  readonly payloadDigest: string;
  readonly wrappedKey: Uint8Array;
  /** Object keys under `shared/<org>/<copy>/`. */
  readonly fileKeys: readonly string[];
  /** For the receipt: field labels and file names, never a value. */
  readonly sharedFields: readonly string[];
  readonly draftVersion: number;
  readonly validatorVersion: string;
  readonly actor: 'user' | 'worker';
  readonly traceId: string;
}

function refusalOf(err: unknown): DeliveryRefusal | undefined {
  const cause = (err as { cause?: { message?: string } }).cause ?? (err as { message?: string });
  return DELIVERY_REFUSALS.find((r) => r === cause.message);
}

/** The id of the copy the employer holds: this one, or the one an earlier attempt already delivered. */
export async function deliverInApp(tx: Tx, d: InAppDelivery): Promise<string> {
  let copyId: string | undefined;
  try {
    const res = await tx.execute<{ id: string }>(sql`
      SELECT app_deliver_in_app(${d.applicationId}::uuid, ${d.copyId}::uuid, ${d.formVersionId}::uuid,
        ${d.candidateName}, ${Buffer.from(d.encPayload)}, ${d.payloadDigest}, ${Buffer.from(d.wrappedKey)},
        ${JSON.stringify(d.fileKeys)}::jsonb, ${JSON.stringify(d.sharedFields)}::jsonb,
        ${d.draftVersion}, ${d.validatorVersion}, ${d.actor}) AS id`);
    copyId = res.rows[0]?.id;
  } catch (err) {
    const refusal = refusalOf(err);
    throw refusal === undefined ? err : new DeliveryRefusedError(refusal);
  }
  if (copyId === undefined) throw new Error('app_deliver_in_app returned no copy');
  if (copyId === d.copyId)
    await tx.insert(auditEvents).values({
      userId: d.userId,
      actor: d.actor === 'user' ? `user:${d.userId}` : 'worker:in_app_delivery',
      action: 'application.delivered',
      targetType: 'application',
      targetId: d.applicationId,
      traceId: d.traceId,
    });
  return copyId;
}

/** Closes the employer's copy, if one is open. True when it did. */
export async function closeSharedCopy(
  tx: Tx,
  application: { readonly id: string; readonly userId: string },
  actor: string,
  traceId: string,
): Promise<boolean> {
  const res = await tx.execute<{ closed: boolean }>(
    sql`SELECT app_withdraw_shared(${application.id}::uuid, ${traceId}) AS closed`,
  );
  if (res.rows[0]?.closed !== true) return false;
  await tx.insert(auditEvents).values({
    userId: application.userId,
    actor,
    action: 'application.copy_withdrawn',
    targetType: 'application',
    targetId: application.id,
    traceId,
  });
  return true;
}

export interface InAppRecipientRow {
  readonly orgId: string;
  readonly employerJobId: string;
  readonly formVersionId: string | null;
  /** The live form's content hash (`nativeFormHash`): the answers must belong to this very form (condition 7). */
  readonly formHash: string | null;
  /** The organisation is verified and the job is listed and not past its closing date. */
  readonly takingApplications: boolean;
  readonly isTest: boolean;
  readonly senderIsOwner: boolean;
  /** Whole days since the oldest domain claim that still holds; null when the organisation is not verified. */
  readonly verifiedDaysAgo: number | null;
  readonly termsVersion: number | null;
}

/** Who would receive this user's application; null when its job is not an in-app one. Read it in the send transaction. */
export async function inAppRecipient(
  tx: Tx,
  applicationId: string,
): Promise<InAppRecipientRow | null> {
  const res = await tx.execute<InAppRecipientRow & Record<string, unknown>>(sql`
    SELECT org_id AS "orgId", employer_job_id AS "employerJobId", form_version_id AS "formVersionId",
           form_hash AS "formHash", taking_applications AS "takingApplications", is_test AS "isTest",
           sender_is_owner AS "senderIsOwner", verified_days_ago AS "verifiedDaysAgo",
           terms_version AS "termsVersion"
      FROM app_in_app_recipient(${applicationId}::uuid)`);
  return res.rows[0] ?? null;
}

/** The days (UTC, `YYYY-MM-DD`) on which the employer opened this user's application. Never who. */
export async function employerOpenedOn(tx: Tx, applicationId: string): Promise<string[]> {
  const res = await tx.execute<{ day: string }>(
    sql`SELECT d::text AS day FROM candidate_copy_reads(${applicationId}::uuid) d`,
  );
  return res.rows.map((r) => r.day);
}

/** Marks an organisation as a staff test one, or not. Runs inside `withOpsTx`; false when nothing changed. */
export async function setOrgTest(
  tx: Tx,
  c: {
    readonly orgId: string;
    readonly isTest: boolean;
    readonly staffId: string;
    readonly traceId: string;
  },
): Promise<boolean> {
  const res = await tx.execute<{ changed: boolean }>(
    sql`SELECT app_set_org_test(${c.orgId}::uuid, ${c.isTest}, ${c.staffId}::uuid, ${c.traceId}) AS changed`,
  );
  return res.rows[0]?.changed === true;
}
