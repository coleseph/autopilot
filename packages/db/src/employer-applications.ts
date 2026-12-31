/**
 * What an organisation may read of the applications it received (T-969 part 2, docs/design/T-969.md
 * section 6; T-970 builds the inbox on it). Every function takes the transaction withEmployerTx opened.
 * The two database functions check the membership and the organisation's verification, audit every
 * call, and never return an application id, a user id or an exact time.
 */
import { sql } from 'drizzle-orm';
import { employerRows } from './employer-jobs.js';
import type { Tx } from './tx.js';

export interface ReceivedApplicationRow {
  readonly copyId: string;
  readonly candidateName: string;
  /** `YYYY-MM-DD`. */
  readonly receivedOn: string;
  readonly state: 'shared' | 'withdrawn';
  readonly withdrawnOn: string | null;
}

export interface ReceivedPageStart {
  readonly receivedOn: string;
  readonly copyId: string;
}

/** Newest day first. A withdrawn application keeps its line, without its content. */
export async function employerApplicationList(
  tx: Tx,
  q: {
    readonly jobId: string;
    readonly after: ReceivedPageStart | null;
    readonly limit: number;
    readonly traceId: string;
  },
): Promise<ReceivedApplicationRow[]> {
  return employerRows<ReceivedApplicationRow>(
    tx,
    sql`SELECT copy_id AS "copyId", candidate_name AS "candidateName", received_on::text AS "receivedOn",
               share_state AS state, withdrawn_on::text AS "withdrawnOn"
          FROM employer_list_applications(${q.jobId}::uuid, ${q.after?.receivedOn ?? null}::date,
                                          ${q.after?.copyId ?? null}::uuid, ${q.limit}, ${q.traceId})`,
  );
}

export interface ReceivedApplicationCopy {
  readonly copyId: string;
  readonly jobId: string;
  readonly formVersionId: string;
  readonly receivedOn: string;
  readonly encPayload: Uint8Array;
  /** For the decrypting read path only: it goes into no response and no log (condition 8). */
  readonly wrappedKey: Uint8Array;
  readonly fileKeys: readonly string[];
}

/** One open copy, or null: withdrawn, another organisation's, unknown, or this one is not verified. */
export async function employerApplicationRead(
  tx: Tx,
  q: { readonly copyId: string; readonly traceId: string },
): Promise<ReceivedApplicationCopy | null> {
  const [row] = await employerRows<ReceivedApplicationCopy>(
    tx,
    sql`SELECT copy_id AS "copyId", job_id AS "jobId", form_version_id AS "formVersionId",
               received_on::text AS "receivedOn", enc_payload AS "encPayload", wrapped_key AS "wrappedKey",
               file_keys AS "fileKeys"
          FROM employer_read_application(${q.copyId}::uuid, ${q.traceId})`,
  );
  return row ?? null;
}

/** An owner accepts a version of the employer terms (condition 15). False when it was already accepted. */
export async function employerTermsAccept(
  tx: Tx,
  a: { readonly version: number; readonly traceId: string },
): Promise<boolean> {
  const [row] = await employerRows<{ accepted: boolean }>(
    tx,
    sql`SELECT employer_accept_terms(${a.version}, ${a.traceId}) AS accepted`,
  );
  return row?.accepted === true;
}
