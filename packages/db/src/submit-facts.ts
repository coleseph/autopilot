/**
 * Facts for the submit-stage lane re-check that live in the database (T-409 section 7), loaded
 * inside the caller's user-scoped transaction. Ids, enums, counts and codes only. Anything
 * missing stays at the value that lowers the lane.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface SubmitFacts {
  readonly applicationId: string;
  readonly state: string;
  readonly profileId: string | null;
  readonly jobId: string | null;
  readonly fitScore: number | null;
  readonly knockoutUnknowns: number;
  readonly riskyIntents: readonly { readonly intent: string; readonly confirmed: boolean }[];
}

/** null when the application is not the user's (or gone). Locks the application row. */
export async function loadSubmitFacts(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<SubmitFacts | null> {
  const app = await tx.execute<{
    state: string;
    profile_id: string | null;
    job_id: string | null;
    score: number | null;
    reasons: string[] | null;
  }>(sql`
    SELECT a.state, a.profile_id, a.job_id, m.score, m.lane_reasons AS reasons
      FROM applications a
      LEFT JOIN matches m ON m.id = a.match_id
     WHERE a.id = ${applicationId} AND a.user_id = ${userId}
     FOR UPDATE OF a`);
  const row = app.rows[0];
  if (row === undefined) return null;
  const risky = await tx.execute<{ intent: string; decision: string }>(sql`
    SELECT aa.intent_key AS intent, aa.decision
      FROM application_answers aa
      JOIN question_intents qi ON qi.key = aa.intent_key
     WHERE aa.application_id = ${applicationId} AND aa.status = 'ready' AND qi.risk_class = 'risky'`);
  return {
    applicationId,
    state: row.state,
    profileId: row.profile_id,
    jobId: row.job_id,
    fitScore: row.score,
    knockoutUnknowns: (row.reasons ?? []).includes('knockout_unanswered') ? 1 : 0,
    riskyIntents: risky.rows.map((r) => ({ intent: r.intent, confirmed: r.decision === 'stored' })),
  };
}
