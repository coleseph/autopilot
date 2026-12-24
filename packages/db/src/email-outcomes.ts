/**
 * T-728 email outcomes (docs/design/T-728-email-outcomes.md E3): the applications an employer
 * email may move. Read in the user's own transaction (withUserTx), so RLS limits it to that user.
 *
 * A candidate is past submit and still open to an employer's reply (`ghosted` included: an interview
 * or a rejection can still arrive), was submitted within the window, and has a company and an ATS.
 * Only ids, the state, the ATS vendor and the company's normalized name leave this function.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export const OUTCOME_CANDIDATE_STATES = [
  'submitted',
  'acknowledged',
  'assessment',
  'interview_requested',
  'interviewing',
  'ghosted',
] as const;

/** Days after submit in which an employer email may still move the application. */
export const OUTCOME_WINDOW_DAYS = 60;

export interface OutcomeCandidate {
  readonly applicationId: string;
  readonly state: (typeof OUTCOME_CANDIDATE_STATES)[number];
  /** The application's ATS (`applications.ats`), compared with the sender's vendor. */
  readonly ats: string;
  /** `companies.normalized_name`, or the lowercased name when that is unset. */
  readonly company: string;
}

export async function listOutcomeCandidates(tx: Tx, userId: string): Promise<OutcomeCandidate[]> {
  const states = sql.join(
    OUTCOME_CANDIDATE_STATES.map((s) => sql`${s}`),
    sql`, `,
  );
  const res = await tx.execute<{
    application_id: string;
    state: OutcomeCandidate['state'];
    ats: string;
    company: string;
  }>(sql`
    SELECT a.id AS application_id, a.state, a.ats,
           coalesce(c.normalized_name, lower(c.name)) AS company
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      JOIN companies c ON c.id = j.company_id
     WHERE a.user_id = ${userId}
       AND a.state IN (${states})
       AND coalesce(c.normalized_name, c.name) IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM application_events e
          WHERE e.application_id = a.id AND e.to_state = 'submitted'
            AND e.created_at > now() - make_interval(days => ${OUTCOME_WINDOW_DAYS}))
     ORDER BY a.id`);
  return res.rows.map((r) => ({
    applicationId: r.application_id,
    state: r.state,
    ats: r.ats,
    company: r.company,
  }));
}
