/**
 * The records of "we fill a step, the person sends" (T-754 part 3, docs/design/T-754.md section 6).
 *
 * Every function here runs in the person's own transaction (`withUserTx`), so row-level security
 * scopes each read and write to them; `fillHealth` is the one exception and returns counts only.
 * Nothing here takes or returns a label, a value or any text of a page.
 */
import { PERSON_SENDS_SYSTEMS, type PersonSendsSystem } from '@autopilot/contracts';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { fillNoticesSeen, stepFillChecks, stepFillSessions, stepFills } from './schema/index.js';
import type { Tx } from './tx.js';

/** How a session ended. A session that is not ended is open. */
export const STEP_FILL_END_REASONS = [
  'site_confirmed',
  'user_reported',
  'check',
  'blocked',
  'closed_tab',
  'off_tenant',
  'permission_removed',
  'timeout',
  'stopped',
  'superseded',
] as const;
export type StepFillEndReason = (typeof STEP_FILL_END_REASONS)[number];

/** The version of the notice that a site may save what is typed before Submit (design section 3, step 4). */
export const FILL_NOTICE_VERSION = 'fill-notice-v1';

/** A press older than this no longer counts toward a confirmation (design section 3, step 7). */
export const STEP_FILL_SESSION_MINUTES = 60;

export interface StepFillSession {
  readonly id: string;
  readonly applicationId: string;
  readonly system: PersonSendsSystem;
  readonly tenant: string;
  readonly jobRef: string;
  readonly lastPressAt: Date | null;
  readonly trustedPressAt: Date | null;
  readonly endedAt: Date | null;
  readonly endedReason: StepFillEndReason | null;
}

export interface OpenStepFillInput {
  readonly userId: string;
  readonly applicationId: string;
  readonly system: PersonSendsSystem;
  readonly tenant: string;
  readonly jobRef: string;
  readonly traceId: string;
}

function systemOf(value: string): PersonSendsSystem {
  const found = PERSON_SENDS_SYSTEMS.find((s) => s === value);
  if (found === undefined) throw new Error('unknown person-sends system');
  return found;
}

function reasonOf(value: string | null): StepFillEndReason | null {
  if (value === null) return null;
  const found = STEP_FILL_END_REASONS.find((r) => r === value);
  if (found === undefined) throw new Error('unknown end reason');
  return found;
}

/**
 * Opens a session for the application. An open one for the same application is ended first
 * (`superseded`), so there is never more than one.
 */
export async function openStepFillSession(tx: Tx, input: OpenStepFillInput): Promise<string> {
  await tx
    .update(stepFillSessions)
    .set({ endedAt: sql`now()`, endedReason: 'superseded' })
    .where(
      and(
        eq(stepFillSessions.applicationId, input.applicationId),
        eq(stepFillSessions.userId, input.userId),
        isNull(stepFillSessions.endedAt),
      ),
    );
  const [row] = await tx
    .insert(stepFillSessions)
    .values({
      userId: input.userId,
      applicationId: input.applicationId,
      system: input.system,
      tenant: input.tenant,
      jobRef: input.jobRef,
      traceId: input.traceId,
    })
    .returning({ id: stepFillSessions.id });
  if (row === undefined) throw new Error('session was not created');
  return row.id;
}

/** The person's own session, or null. Another person's id is null too (RLS). */
export async function loadStepFillSession(tx: Tx, id: string): Promise<StepFillSession | null> {
  const [r] = await tx
    .select()
    .from(stepFillSessions)
    .where(eq(stepFillSessions.id, id))
    .for('update');
  if (r === undefined) return null;
  return {
    id: r.id,
    applicationId: r.applicationId,
    system: systemOf(r.system),
    tenant: r.tenant,
    jobRef: r.jobRef,
    lastPressAt: r.lastPressAt,
    trustedPressAt: r.trustedPressAt,
    endedAt: r.endedAt,
    endedReason: reasonOf(r.endedReason),
  };
}

/** The person pressed "Fill this step": values were handed out for this session. */
export async function touchStepFillPress(tx: Tx, id: string): Promise<void> {
  await tx
    .update(stepFillSessions)
    // Our own fill ends the standing of any earlier trusted press (design D17).
    .set({ lastPressAt: sql`now()`, trustedPressAt: null })
    .where(and(eq(stepFillSessions.id, id), isNull(stepFillSessions.endedAt)));
}

/** The page reported a trusted press of the person's own, made after our last action. */
export async function markTrustedPress(tx: Tx, id: string): Promise<void> {
  await tx
    .update(stepFillSessions)
    .set({ trustedPressAt: sql`now()` })
    .where(and(eq(stepFillSessions.id, id), isNull(stepFillSessions.endedAt)));
}

/** Ends an open session. True when this call ended it. */
export async function endStepFillSession(
  tx: Tx,
  id: string,
  reason: StepFillEndReason,
): Promise<boolean> {
  const rows = await tx
    .update(stepFillSessions)
    .set({ endedAt: sql`now()`, endedReason: reason })
    .where(and(eq(stepFillSessions.id, id), isNull(stepFillSessions.endedAt)))
    .returning({ id: stepFillSessions.id });
  return rows.length > 0;
}

export interface StepFillCounts {
  readonly filled: number;
  readonly hadValue: number;
  readonly yours: number;
  readonly neverFilled: number;
}

/** One row per press. The step number is counted here, never taken from the client. */
export async function recordStepFill(
  tx: Tx,
  input: {
    userId: string;
    sessionId: string;
    counts: StepFillCounts;
    s3Keys: readonly string[];
    traceId: string;
  },
): Promise<number> {
  const stepNo = (await stepFillCount(tx, input.sessionId)) + 1;
  await tx.insert(stepFills).values({
    userId: input.userId,
    sessionId: input.sessionId,
    stepNo,
    filled: input.counts.filled,
    hadValue: input.counts.hadValue,
    yours: input.counts.yours,
    neverFilled: input.counts.neverFilled,
    s3Keys: [...input.s3Keys],
    traceId: input.traceId,
  });
  return stepNo;
}

/** How many presses this session has recorded. */
export async function stepFillCount(tx: Tx, sessionId: string): Promise<number> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(stepFills)
    .where(eq(stepFills.sessionId, sessionId));
  return r?.n ?? 0;
}

/** A visible check or a block page was met for this application. Kept for good; the first one stays. */
export async function recordFillCheck(
  tx: Tx,
  userId: string,
  applicationId: string,
  kind: 'check' | 'blocked',
): Promise<boolean> {
  const rows = await tx
    .insert(stepFillChecks)
    .values({ userId, applicationId, kind })
    .onConflictDoNothing()
    .returning({ id: stepFillChecks.applicationId });
  return rows.length > 0;
}

export async function fillCheckSeen(tx: Tx, applicationId: string): Promise<boolean> {
  const [r] = await tx
    .select({ id: stepFillChecks.applicationId })
    .from(stepFillChecks)
    .where(eq(stepFillChecks.applicationId, applicationId));
  return r !== undefined;
}

export async function fillNoticeSeen(
  tx: Tx,
  userId: string,
  system: PersonSendsSystem,
  version: string = FILL_NOTICE_VERSION,
): Promise<boolean> {
  const [r] = await tx
    .select({ at: fillNoticesSeen.seenAt })
    .from(fillNoticesSeen)
    .where(
      and(
        eq(fillNoticesSeen.userId, userId),
        eq(fillNoticesSeen.system, system),
        eq(fillNoticesSeen.noticeVersion, version),
      ),
    );
  return r !== undefined;
}

export async function markFillNoticeSeen(
  tx: Tx,
  userId: string,
  system: PersonSendsSystem,
  version: string = FILL_NOTICE_VERSION,
): Promise<void> {
  await tx
    .insert(fillNoticesSeen)
    .values({ userId, system, noticeVersion: version })
    .onConflictDoNothing();
}

/** Counts for the monitor, across people, since the switch last changed. Numbers only. */
export interface FillHealth {
  readonly audience: 'nobody' | 'owner' | 'everyone';
  readonly blocked: boolean;
  readonly tagged: boolean;
  readonly checksSinceOpen: number;
  readonly daySessions: number;
  readonly dayCheckSessions: number;
  readonly dayCheckPeople: number;
  readonly weekSessions: number;
  readonly weekCheckSessions: number;
}

/** Null when the system has no switch row: the monitor then does nothing, and filling is off anyway. */
export async function fillHealth(tx: Tx, system: PersonSendsSystem): Promise<FillHealth | null> {
  systemOf(system);
  const res = await tx.execute<{
    audience: string;
    blocked: boolean;
    tagged: boolean;
    checks_since_open: number;
    day_sessions: number;
    day_check_sessions: number;
    day_check_people: number;
    week_sessions: number;
    week_check_sessions: number;
  }>(sql`SELECT * FROM app_fill_health(${system})`);
  const r = res.rows[0];
  if (r === undefined) return null;
  const audience = r.audience === 'owner' || r.audience === 'everyone' ? r.audience : 'nobody';
  return {
    audience,
    blocked: r.blocked,
    tagged: r.tagged,
    checksSinceOpen: r.checks_since_open,
    daySessions: r.day_sessions,
    dayCheckSessions: r.day_check_sessions,
    dayCheckPeople: r.day_check_people,
    weekSessions: r.week_sessions,
    weekCheckSessions: r.week_check_sessions,
  };
}

export interface StepFillApplication {
  readonly id: string;
  readonly state: string;
  /** The employer of the job, for the saved-answer reuse rule; null when the board has none. */
  readonly companyId: string | null;
}

/**
 * The person's own application for the job an address names: the system, the tenant (the board's
 * slug) and the vendor's job reference. The client never chooses the application.
 */
export async function findStepFillApplication(
  tx: Tx,
  userId: string,
  place: { system: PersonSendsSystem; tenant: string; jobRef: string },
): Promise<StepFillApplication | null> {
  const res = await tx.execute<{ id: string; state: string; company_id: string | null }>(sql`
    SELECT a.id, a.state, b.company_id
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      JOIN company_boards b ON b.id = j.board_id
     WHERE a.user_id = ${userId}
       AND a.ats = ${place.system}
       AND b.ats = ${place.system}
       AND lower(b.slug) = lower(${place.tenant})
       AND j.external_id = ${place.jobRef}
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT 1`);
  const r = res.rows[0];
  return r === undefined ? null : { id: r.id, state: r.state, companyId: r.company_id };
}

/** The hiring system of the person's own application, or null when it is not theirs. */
export async function applicationSystem(tx: Tx, applicationId: string): Promise<string | null> {
  const res = await tx.execute<{ ats: string | null }>(
    sql`SELECT a.ats FROM applications a WHERE a.id = ${applicationId}`,
  );
  return res.rows[0]?.ats ?? null;
}

export interface LibraryAnswer {
  readonly key: string;
  /** S3 by the stored intent, or held encrypted: such a row never carries a value here. */
  readonly sensitive: boolean;
  readonly value: string | null;
}

/**
 * The person's stored answers for these intent keys. A sensitive answer comes back without its
 * value: this function never decrypts, so a caller cannot hand one out by mistake.
 */
export async function loadLibraryAnswers(
  tx: Tx,
  userId: string,
  keys: readonly string[],
): Promise<LibraryAnswer[]> {
  if (keys.length === 0) return [];
  const list = sql.join(
    [...new Set(keys)].map((k) => sql`${k}`),
    sql`, `,
  );
  const res = await tx.execute<{
    key: string;
    sensitivity: string;
    value: string | null;
    enc: boolean;
  }>(sql`
    SELECT qi.key, qi.sensitivity, a.value, a.enc_value IS NOT NULL AS enc
      FROM answers a JOIN question_intents qi ON qi.id = a.intent_id
     WHERE a.user_id = ${userId} AND qi.key IN (${list})`);
  return res.rows.map((r) => {
    const sensitive =
      r.enc || (r.sensitivity !== 'S1' && r.sensitivity !== 'S2' && r.sensitivity !== 'S0');
    return { key: r.key, sensitive, value: sensitive ? null : r.value };
  });
}

/**
 * The account's own name and phone, which answer the matching intent keys when no answer is stored.
 * The email is not read here: a form's email is chosen per application (T-1014, `replyEmailRef`).
 */
export async function loadAccountContact(
  tx: Tx,
  userId: string,
): Promise<{ legal_name: string | null; phone: string | null }> {
  const res = await tx.execute<{ legal_name: string | null; phone: string | null }>(
    sql`SELECT u.legal_name, u.phone FROM users u WHERE u.id = ${userId}`,
  );
  return res.rows[0] ?? { legal_name: null, phone: null };
}

/** Ends the person's open session for this application, if there is one. */
export async function endOpenStepFillSession(
  tx: Tx,
  applicationId: string,
  reason: StepFillEndReason,
): Promise<boolean> {
  const rows = await tx
    .update(stepFillSessions)
    .set({ endedAt: sql`now()`, endedReason: reason })
    .where(and(eq(stepFillSessions.applicationId, applicationId), isNull(stepFillSessions.endedAt)))
    .returning({ id: stepFillSessions.id });
  return rows.length > 0;
}
