/**
 * The person's own record of an application sent to an employer in the app (T-969 D5): written by the
 * delivery function, read here under RLS as that user. It holds labels and file names, never a value.
 */
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { applicationReceipts } from './schema/shared-applications.js';
import type { Tx } from './tx.js';

export interface ApplicationReceiptRow {
  readonly orgName: string;
  readonly jobTitle: string;
  readonly sentAt: Date;
  readonly withdrawnAt: Date | null;
  readonly sharedFields: string[];
  /** Who sent it: the person with their own press, or the worker under their approval. */
  readonly actor: 'user' | 'worker';
}

/** Null when this application was not sent in the app, or is not the caller's. */
export async function readReceipt(
  tx: Tx,
  applicationId: string,
): Promise<ApplicationReceiptRow | null> {
  const [row] = await tx
    .select()
    .from(applicationReceipts)
    .where(eq(applicationReceipts.applicationId, applicationId));
  if (row === undefined) return null;
  const { orgName, jobTitle, sentAt, withdrawnAt } = row;
  return {
    orgName,
    jobTitle,
    sentAt,
    withdrawnAt,
    sharedFields: z.array(z.string()).parse(row.sharedFields),
    actor: row.actor === 'user' ? 'user' : 'worker',
  };
}
