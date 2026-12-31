/**
 * What the send gate reads about the person's current employer (T-998). Read in the caller's own user
 * transaction at send time, with no cache, so an answer given a moment ago counts at once. Only the
 * one-word verdict leaves this file: the typed name and its folded key stay in this module and never
 * reach a log, an event or a model call (they are S2 and never_llm in the register).
 */
import { employerVerdict, type EmployerAnswerFact, type EmployerVerdict } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

interface Row extends Record<string, unknown> {
  kind: 'employer' | 'none';
  answer: 'never' | 'usual' | 'left' | null;
  name_key: string | null;
  company_id: string | null;
}

/** The person's stored answers, nothing else. An empty list means the question has not been asked. */
export async function loadEmployerAnswers(
  tx: Tx,
  userId: string,
): Promise<readonly EmployerAnswerFact[]> {
  const res = await tx.execute<Row>(sql`
    SELECT kind, answer, name_key, company_id FROM employer_answers WHERE user_id = ${userId}`);
  return res.rows.map((r) => ({
    kind: r.kind,
    answer: r.answer,
    nameKey: r.name_key,
    companyId: r.company_id,
  }));
}

/** The verdict for one job: its company ids, and the names of the company and its duplicate. */
export async function loadEmployerVerdict(
  tx: Tx,
  userId: string,
  job: { readonly companyIds: readonly string[]; readonly companyNames: readonly string[] },
): Promise<EmployerVerdict> {
  return employerVerdict(await loadEmployerAnswers(tx, userId), job);
}
