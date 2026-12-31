/**
 * T-956 ask once: what a needs-you answer to a plain (unmapped) question needs before it may be
 * saved. The worker stores the question's key input (intents askedFieldOf) on the item; the
 * employer comes from the application's job. The answer itself is written by the API through
 * the intents store, which checks the wording again.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export class NeedsYouConflictError extends Error {
  constructor(
    readonly code:
      | 'not_found'
      | 'already_resolved'
      | 'wrong_kind'
      | 'cannot_save'
      | 'sensitive_answer'
      /** T-956: the intent is not one this item offers. */
      | 'not_offered',
  ) {
    super(`needs-you item ${code}`);
    this.name = 'NeedsYouConflictError';
  }
}

export interface SavableQuestion {
  readonly askedField: unknown;
  readonly companyId: string;
}

/** Throws cannot_save without a stored key input, on a per-company item, or with no employer. */
export async function savableQuestion(
  tx: Tx,
  item: {
    readonly applicationId: string;
    readonly reason: string | null;
    readonly askedField: unknown;
  },
): Promise<SavableQuestion> {
  if (item.askedField === undefined || item.reason === 'per_company')
    throw new NeedsYouConflictError('cannot_save');
  const res = await tx.execute<{ company_id: string | null }>(sql`
    SELECT j.company_id FROM applications a JOIN jobs j ON j.id = a.job_id
     WHERE a.id = ${item.applicationId}`);
  const companyId = res.rows[0]?.company_id ?? null;
  if (companyId === null) throw new NeedsYouConflictError('cannot_save');
  return { askedField: item.askedField, companyId };
}
