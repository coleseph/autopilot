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

/** One stored answer as the person typed it, for the page that shows and edits them. */
export interface EmployerAnswerRow {
  readonly name: string;
  readonly answer: 'never' | 'usual' | 'left';
}

/** What the person has answered, in the order they gave it. `answered` is false until the first save. */
export async function readEmployerAnswers(
  tx: Tx,
  userId: string,
): Promise<{ answered: boolean; none: boolean; employers: EmployerAnswerRow[] }> {
  const res = await tx.execute<Row & { employer_name: string | null }>(sql`
    SELECT kind, answer, name_key, company_id, employer_name FROM employer_answers
    WHERE user_id = ${userId} ORDER BY created_at, id`);
  const employers = res.rows
    .filter((r) => r.kind === 'employer' && r.answer !== null && r.employer_name !== null)
    .map((r) => ({
      name: r.employer_name as string,
      answer: r.answer as EmployerAnswerRow['answer'],
    }));
  return {
    answered: res.rows.length > 0,
    none: res.rows.some((r) => r.kind === 'none'),
    employers,
  };
}

/** Replaces every stored answer with these. `nameKey` is the folded name (normalizeCompanyName). */
export async function replaceEmployerAnswers(
  tx: Tx,
  userId: string,
  next:
    | { kind: 'none' }
    | {
        kind: 'employers';
        rows: readonly { name: string; nameKey: string; answer: EmployerAnswerRow['answer'] }[];
      },
): Promise<void> {
  await tx.execute(sql`DELETE FROM employer_answers WHERE user_id = ${userId}`);
  if (next.kind === 'none') {
    await tx.execute(sql`INSERT INTO employer_answers (user_id, kind) VALUES (${userId}, 'none')`);
    return;
  }
  for (const r of next.rows) {
    await tx.execute(sql`
      INSERT INTO employer_answers (user_id, kind, answer, employer_name, name_key)
      VALUES (${userId}, 'employer', ${r.answer}, ${r.name}, ${r.nameKey})`);
  }
}

/**
 * The verdict for one application's job, for the review screen's approve (T-998 AC 9). Reads the job's
 * company and the company its duplicate points to, as the send gate does. `clear` when the job has none.
 */
export async function loadApplicationEmployerVerdict(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<EmployerVerdict> {
  const res = await tx.execute<{
    company_id: string | null;
    dup_company_id: string | null;
    company_name: string | null;
    dup_company_name: string | null;
  }>(sql`
    SELECT j.company_id, dj.company_id AS dup_company_id, co.name AS company_name, dco.name AS dup_company_name
      FROM applications a JOIN jobs j ON j.id = a.job_id
      LEFT JOIN jobs dj ON dj.id = j.duplicate_of
      LEFT JOIN companies co ON co.id = j.company_id LEFT JOIN companies dco ON dco.id = dj.company_id
     WHERE a.id = ${applicationId} AND a.user_id = ${userId}`);
  const h = res.rows[0];
  if (h === undefined) return 'clear';
  return loadEmployerVerdict(tx, userId, {
    companyIds: [h.company_id, h.dup_company_id].filter((x): x is string => x !== null),
    companyNames: [h.company_name, h.dup_company_name].filter((x): x is string => x !== null),
  });
}
