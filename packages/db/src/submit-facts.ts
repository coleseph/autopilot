/**
 * Facts for the submit-stage lane re-check that live in the database (T-409 section 7), loaded
 * inside the caller's user-scoped transaction. Ids, enums, counts and codes only. Anything
 * missing stays at the value that lowers the lane.
 */
import { sql } from 'drizzle-orm';
import { roleSentElsewhere } from './role.js';
import { FORM_USABLE_J } from './crawl-detail.js';
import type { Tx } from './tx.js';

export interface SubmitFacts {
  readonly applicationId: string;
  readonly state: string;
  readonly profileId: string | null;
  readonly jobId: string | null;
  readonly fitScore: number | null;
  readonly knockoutUnknowns: number;
  readonly riskyIntents: readonly { readonly intent: string; readonly confirmed: boolean }[];
  /** T-952: another copy of this role was already sent; the send is refused. */
  readonly roleSent: boolean;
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
    // `knockout_unanswered` on a match placed by lane-v1, `knockout` since lane-v2 (T-956).
    knockoutUnknowns: (row.reasons ?? []).some(
      (c) => c === 'knockout_unanswered' || c === 'knockout',
    )
      ? 1
      : 0,
    riskyIntents: risky.rows.map((r) => ({ intent: r.intent, confirmed: r.decision === 'stored' })),
    roleSent: await roleSentElsewhere(tx, applicationId),
  };
}

export interface AutoApplication {
  readonly state: string;
  readonly lane: string | null;
  /** The job's canonical posting URL (untrusted text; callers parse and check the host). */
  readonly url: string | null;
  /** The stored FormSchema JSON (unparsed), or null when none was recorded. */
  readonly schema: unknown;
  readonly formSchemaId: string | null;
  /**
   * T-821 D8: the crawl has not read the form of the listing now stored (still reading, answered
   * 404, or given up). `schema` and `formSchemaId` are then null: an older form is never used.
   */
  readonly formBeingRead: boolean;
  /** T-952: another copy of this role was already sent; no form may be opened. */
  readonly roleSent: boolean;
  /**
   * T-956: `defer_send` set a time that has not come yet (`send_after` is later than the database
   * clock). Nothing is launched, served or sent while this holds. A `send_after` in the past, or
   * none, says nothing about the application: only this comparison does.
   */
  readonly waiting: boolean;
}

/** The application, its job's URL and the job's stored form schema; null if not the user's. */
export async function loadAutoApplication(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<AutoApplication | null> {
  const res = await tx.execute<{
    state: string;
    lane: string | null;
    url: string | null;
    schema: unknown;
    form_schema_id: string | null;
    form_reading: boolean;
    waiting: boolean;
  }>(sql`
    SELECT a.state, a.lane, j.canonical_url AS url, fs.schema, fs.id AS form_schema_id,
           NOT (${FORM_USABLE_J}) AS form_reading,
           coalesce(a.send_after > now(), false) AS waiting
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      LEFT JOIN form_schemas fs ON fs.id = j.form_schema_id AND ${FORM_USABLE_J}
     WHERE a.id = ${applicationId} AND a.user_id = ${userId}`);
  const r = res.rows[0];
  return r === undefined
    ? null
    : {
        state: r.state,
        lane: r.lane,
        url: r.url,
        schema: r.schema,
        formSchemaId: r.form_schema_id,
        formBeingRead: r.form_reading,
        waiting: r.waiting,
        roleSent: await roleSentElsewhere(tx, applicationId),
      };
}
