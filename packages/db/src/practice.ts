/**
 * Practice sessions and the spaced-repetition schedule (T-602 design sections 5 to 8). Every call
 * runs inside the user's own transaction (RLS), so a session or schedule row of another user is
 * simply not there. The score cache is this user's own sessions: there is no shared table, so one
 * user can never learn that another gave the same answer. Nothing here logs transcript text.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export type PracticeMode = 'voice' | 'text';
export type PracticeStatus = 'awaiting_answer' | 'transcribing' | 'scoring' | 'done' | 'failed';
export type PracticeFailure =
  'stt_failed' | 'too_short' | 'too_long' | 'no_speech' | 'score_unavailable';

export interface NewSession {
  readonly questionKey: string;
  /** From our packs and templates only, at most 400 characters. */
  readonly questionText: string;
  readonly mode: PracticeMode;
  readonly prepPackId?: string | null;
}

export async function createPracticeSession(
  tx: Tx,
  userId: string,
  s: NewSession,
): Promise<string> {
  // Foreign keys ignore RLS, so the pack must be proven to be this user's own in the SQL.
  const packId = s.prepPackId ?? null;
  const res = await tx.execute<{ id: string }>(sql`
    INSERT INTO practice_sessions (user_id, prep_pack_id, question_key, question_text, mode)
    SELECT ${userId}::uuid, ${packId}::uuid, ${s.questionKey}, ${s.questionText}, ${s.mode}
     WHERE ${packId}::uuid IS NULL
        OR EXISTS (SELECT 1 FROM prep_packs p
                    WHERE p.id = ${packId}::uuid AND p.user_id = app_current_user_id())
    RETURNING id`);
  const id = res.rows[0]?.id;
  if (id === undefined) throw new Error('practice session was not created (prep pack not owned)');
  return id;
}

export interface PracticeSessionRow {
  readonly id: string;
  readonly mode: PracticeMode;
  readonly status: PracticeStatus;
  readonly questionKey: string;
  readonly questionText: string;
  readonly audioFileId: string | null;
  readonly audioDeletedAt: string | null;
  readonly durationMs: number | null;
  readonly transcript: string | null;
  readonly metrics: unknown;
  readonly rubricScores: unknown;
  readonly feedback: string | null;
  readonly judgement: unknown;
  readonly failure: PracticeFailure | null;
  readonly createdAt: string;
}

type RawSession = {
  id: string;
  mode: PracticeMode;
  status: PracticeStatus;
  question_key: string;
  question_text: string;
  audio_file_id: string | null;
  audio_deleted_at: Date | null;
  duration_ms: number | null;
  transcript: string | null;
  metrics: unknown;
  rubric_scores: unknown;
  feedback: string | null;
  judgement: unknown;
  failure: PracticeFailure | null;
  created_at: Date;
};

const toRow = (r: RawSession): PracticeSessionRow => ({
  id: r.id,
  mode: r.mode,
  status: r.status,
  questionKey: r.question_key,
  questionText: r.question_text,
  audioFileId: r.audio_file_id,
  audioDeletedAt: r.audio_deleted_at ? new Date(r.audio_deleted_at).toISOString() : null,
  durationMs: r.duration_ms,
  transcript: r.transcript,
  metrics: r.metrics,
  rubricScores: r.rubric_scores,
  feedback: r.feedback,
  judgement: r.judgement,
  failure: r.failure,
  createdAt: new Date(r.created_at).toISOString(),
});

const COLUMNS = sql`id, mode, status, question_key, question_text, audio_file_id, audio_deleted_at,
  duration_ms, transcript, metrics, rubric_scores, feedback, judgement, failure, created_at`;

export async function getPracticeSession(tx: Tx, id: string): Promise<PracticeSessionRow | null> {
  const res = await tx.execute<RawSession>(
    sql`SELECT ${COLUMNS} FROM practice_sessions WHERE id = ${id}`,
  );
  const r = res.rows[0];
  return r ? toRow(r) : null;
}

export type AcceptAnswer =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'voice'; readonly fileId: string; readonly durationMs: number };
export type AcceptResult = 'accepted' | 'not_found' | 'already_answered' | 'wrong_mode';

/**
 * Takes the one answer a session accepts: only while `awaiting_answer`, so a second call is
 * refused (409 at the API). A text answer moves the session to `scoring`, a voice answer to
 * `transcribing`. The caller has already checked the file (owner, audio, clean, unlinked).
 */
export async function acceptPracticeAnswer(
  tx: Tx,
  id: string,
  answer: AcceptAnswer,
): Promise<AcceptResult> {
  const cur = await tx.execute<{ status: PracticeStatus; mode: PracticeMode }>(
    sql`SELECT status, mode FROM practice_sessions WHERE id = ${id} FOR UPDATE`,
  );
  const row = cur.rows[0];
  if (!row) return 'not_found';
  if (row.status !== 'awaiting_answer') return 'already_answered';
  if (row.mode !== answer.kind) return 'wrong_mode';
  if (answer.kind === 'text') {
    await tx.execute(
      sql`UPDATE practice_sessions SET transcript = ${answer.text}, status = 'scoring' WHERE id = ${id}`,
    );
  } else {
    // The file must be this user's own audio file; a foreign key alone would accept anyone's.
    const upd = await tx.execute(sql`
      UPDATE practice_sessions
         SET audio_file_id = ${answer.fileId}, duration_ms = ${answer.durationMs},
             status = 'transcribing'
       WHERE id = ${id}
         AND EXISTS (SELECT 1 FROM files f
                      WHERE f.id = ${answer.fileId} AND f.user_id = app_current_user_id()
                        AND f.purpose = 'audio' AND f.scan_status = 'clean')`);
    if ((upd.rowCount ?? 0) === 0) return 'not_found';
  }
  return 'accepted';
}

/**
 * The model's judgement for this user's earlier session with the same score key, or null. Only
 * this user's rows are visible (RLS), and the session being scored is excluded.
 */
export async function findCachedJudgement(
  tx: Tx,
  scoreKey: string,
  rubricVersion: number,
  exceptSessionId: string,
): Promise<unknown> {
  const res = await tx.execute<{ judgement: unknown }>(sql`
    SELECT judgement FROM practice_sessions
     WHERE user_id = app_current_user_id()
       AND score_key = ${scoreKey} AND rubric_version = ${rubricVersion}
       AND judgement IS NOT NULL AND id <> ${exceptSessionId}
     ORDER BY created_at DESC LIMIT 1`);
  return res.rows[0]?.judgement ?? null;
}

export interface Completion {
  readonly transcript: string;
  readonly metrics: unknown;
  readonly judgement: unknown;
  readonly rubricScores: unknown;
  readonly feedback: string;
  readonly scoreKey: string;
  readonly rubricVersion: number;
  readonly sttProvider: string | null;
  /** Set when the session finished without the model's judgement (`score_unavailable`). */
  readonly failure?: PracticeFailure | null;
}

export async function completePracticeSession(tx: Tx, id: string, c: Completion): Promise<void> {
  await tx.execute(sql`
    UPDATE practice_sessions
       SET transcript = ${c.transcript}, metrics = ${JSON.stringify(c.metrics)}::jsonb,
           judgement = ${c.judgement === null ? null : JSON.stringify(c.judgement)}::jsonb,
           rubric_scores = ${JSON.stringify(c.rubricScores)}::jsonb, feedback = ${c.feedback},
           score_key = ${c.scoreKey}, rubric_version = ${c.rubricVersion},
           stt_provider = ${c.sttProvider}, status = 'done', failure = ${c.failure ?? null}
     WHERE id = ${id}`);
}

export async function failPracticeSession(
  tx: Tx,
  id: string,
  failure: PracticeFailure,
): Promise<void> {
  await tx.execute(
    sql`UPDATE practice_sessions SET status = 'failed', failure = ${failure} WHERE id = ${id}`,
  );
}

/** Deletes the session row and returns the audio file it linked, so the caller can delete the object. */
export async function deletePracticeSession(tx: Tx, id: string): Promise<string | null | false> {
  const res = await tx.execute<{ audio_file_id: string | null }>(
    sql`DELETE FROM practice_sessions WHERE id = ${id} RETURNING audio_file_id`,
  );
  const row = res.rows[0];
  return row ? row.audio_file_id : false;
}

/** Answers this user started since `since` (the 30-a-day limit). */
export async function answersSince(tx: Tx, since: Date): Promise<number> {
  const res = await tx.execute<{ n: string }>(sql`
    SELECT count(*)::text AS n FROM practice_sessions
     WHERE status <> 'awaiting_answer' AND created_at >= ${since.toISOString()}`);
  return Number(res.rows[0]?.n ?? 0);
}

export interface ScheduleRow {
  readonly questionKey: string;
  readonly box: 1 | 2 | 3 | 4 | 5;
  readonly dueAt: string;
  readonly lastScore: number;
}

export async function getScheduleBox(tx: Tx, questionKey: string): Promise<number | null> {
  const res = await tx.execute<{ box: number }>(
    sql`SELECT box FROM practice_schedule WHERE question_key = ${questionKey}`,
  );
  return res.rows[0]?.box ?? null;
}

export async function upsertSchedule(
  tx: Tx,
  userId: string,
  s: {
    questionKey: string;
    box: number;
    dueAt: Date;
    lastScore: number;
    sessionId: string;
  },
): Promise<void> {
  // last_session_id is a foreign key (ignores RLS): it must be one of this user's own sessions.
  const own = await tx.execute(
    sql`SELECT 1 FROM practice_sessions WHERE id = ${s.sessionId} AND user_id = app_current_user_id()`,
  );
  if (own.rows.length === 0) throw new Error('practice schedule session is not owned');
  await tx.execute(sql`
    INSERT INTO practice_schedule (user_id, question_key, box, due_at, last_score, last_session_id)
    VALUES (${userId}, ${s.questionKey}, ${s.box}, ${s.dueAt.toISOString()}, ${s.lastScore},
            ${s.sessionId})
    ON CONFLICT (user_id, question_key) DO UPDATE
      SET box = EXCLUDED.box, due_at = EXCLUDED.due_at, last_score = EXCLUDED.last_score,
          last_session_id = EXCLUDED.last_session_id`);
}

/** Questions due now, earliest first. */
export async function listDueSchedule(tx: Tx, now: Date, limit = 10): Promise<ScheduleRow[]> {
  const res = await tx.execute<{
    question_key: string;
    box: 1 | 2 | 3 | 4 | 5;
    due_at: Date;
    last_score: number;
  }>(sql`
    SELECT question_key, box, due_at, last_score FROM practice_schedule
     WHERE due_at <= ${now.toISOString()} ORDER BY due_at, question_key LIMIT ${limit}`);
  return res.rows.map((r) => ({
    questionKey: r.question_key,
    box: r.box,
    dueAt: new Date(r.due_at).toISOString(),
    lastScore: r.last_score,
  }));
}

/** Every question key this user has practised (so the queue can show unanswered ones next). */
export async function practisedKeys(tx: Tx): Promise<string[]> {
  const res = await tx.execute<{ question_key: string }>(
    sql`SELECT question_key FROM practice_schedule`,
  );
  return res.rows.map((r) => r.question_key);
}

export interface PrepQuestion {
  readonly id: string;
  readonly text: string;
  readonly origin: 'pack' | 'req';
}

/**
 * Questions in this user's prep packs (T-601 stores `{ v: 1, questions: [{ id, text, origin }] }`).
 * The text is ours (reviewed packs and our templates), never posting text on its own.
 */
export async function listPrepQuestions(tx: Tx, limit = 60): Promise<PrepQuestion[]> {
  const res = await tx.execute<{ id: string; text: string; origin: string | null }>(sql`
    SELECT q->>'id' AS id, q->>'text' AS text, q->>'origin' AS origin
      FROM prep_packs p, jsonb_array_elements(COALESCE(p.questions->'questions', '[]'::jsonb)) q
     WHERE q->>'id' IS NOT NULL AND q->>'text' IS NOT NULL
     ORDER BY p.created_at DESC LIMIT ${limit}`);
  return res.rows.map((r) => ({
    id: r.id,
    text: r.text.slice(0, 400),
    origin: r.origin === 'req' ? 'req' : 'pack',
  }));
}

export async function findPrepQuestion(tx: Tx, questionId: string): Promise<PrepQuestion | null> {
  const res = await tx.execute<{ id: string; text: string; origin: string | null }>(sql`
    SELECT q->>'id' AS id, q->>'text' AS text, q->>'origin' AS origin
      FROM prep_packs p, jsonb_array_elements(COALESCE(p.questions->'questions', '[]'::jsonb)) q
     WHERE q->>'id' = ${questionId} LIMIT 1`);
  const r = res.rows[0];
  return r
    ? { id: r.id, text: r.text.slice(0, 400), origin: r.origin === 'req' ? 'req' : 'pack' }
    : null;
}

/** What the transcribe step needs: the clean audio object and any provider job already started. */
export interface VoiceJob {
  readonly status: PracticeStatus;
  readonly objectKey: string | null;
  readonly fileId: string | null;
  readonly sttJobId: string | null;
  readonly durationMs: number | null;
}

export async function getVoiceJob(tx: Tx, id: string): Promise<VoiceJob | null> {
  const res = await tx.execute<{
    status: PracticeStatus;
    object_key: string | null;
    file_id: string | null;
    stt_job_id: string | null;
    duration_ms: number | null;
  }>(sql`
    SELECT p.status, f.object_key, f.id AS file_id, p.stt_job_id, p.duration_ms
      FROM practice_sessions p LEFT JOIN files f ON f.id = p.audio_file_id
     WHERE p.id = ${id} AND p.mode = 'voice'`);
  const r = res.rows[0];
  return r
    ? {
        status: r.status,
        objectKey: r.object_key,
        fileId: r.file_id,
        sttJobId: r.stt_job_id,
        durationMs: r.duration_ms,
      }
    : null;
}

/** Records the provider job once; a replay keeps the first id. Returns the id now stored. */
export async function setSttJob(tx: Tx, id: string, jobId: string): Promise<string> {
  const res = await tx.execute<{ stt_job_id: string }>(sql`
    UPDATE practice_sessions SET stt_job_id = coalesce(stt_job_id, ${jobId})
     WHERE id = ${id} RETURNING stt_job_id`);
  const stored = res.rows[0]?.stt_job_id;
  if (stored === undefined) throw new Error('practice session not found');
  return stored;
}

/**
 * Stores the transcript and the numbers derived from the word timings (never the timings), and
 * moves a `transcribing` session to `scoring`. Returns false when it was not `transcribing`.
 */
export async function saveTranscript(
  tx: Tx,
  id: string,
  t: { transcript: string; metrics: unknown; sttProvider: string },
): Promise<boolean> {
  const res = await tx.execute(sql`
    UPDATE practice_sessions
       SET transcript = ${t.transcript}, metrics = ${JSON.stringify(t.metrics)}::jsonb,
           stt_provider = ${t.sttProvider}, status = 'scoring'
     WHERE id = ${id} AND status = 'transcribing'`);
  return (res.rowCount ?? 0) > 0;
}

/**
 * The audio is gone from the buckets: clears the session's link, stamps `audio_deleted_at` and
 * deletes the file row, in the user's own transaction. Returns false when there was no link.
 */
export async function unlinkOwnAudio(tx: Tx, id: string): Promise<boolean> {
  const cur = await tx.execute<{ audio_file_id: string | null }>(
    sql`SELECT audio_file_id FROM practice_sessions WHERE id = ${id} FOR UPDATE`,
  );
  const fileId = cur.rows[0]?.audio_file_id;
  if (fileId === undefined || fileId === null) return false;
  await tx.execute(
    sql`UPDATE practice_sessions SET audio_file_id = NULL, audio_deleted_at = now() WHERE id = ${id}`,
  );
  await tx.execute(sql`DELETE FROM files WHERE id = ${fileId} AND purpose = 'audio'`);
  return true;
}

/** Spoken seconds this user has used in a `YYYY-MM` period (usage_ledger, own rows by RLS). */
export async function voiceSecondsUsed(tx: Tx, period: string): Promise<number> {
  const res = await tx.execute<{ n: string }>(sql`
    SELECT coalesce(sum(quantity), 0)::text AS n FROM usage_ledger
     WHERE meter = 'voice_seconds' AND period = ${period} AND meter_state <> 'voided'`);
  return Number(res.rows[0]?.n ?? 0);
}

export const VOICE_CONSENT_POLICY = '2026-12-19';

/** True when the user's latest `voice_audio` consent row is a grant. */
export async function hasVoiceConsent(tx: Tx): Promise<boolean> {
  const res = await tx.execute<{ granted: boolean }>(sql`
    SELECT granted FROM consents WHERE purpose = 'voice_audio' AND user_id = app_current_user_id()
     ORDER BY created_at DESC, id DESC LIMIT 1`);
  return res.rows[0]?.granted === true;
}

/** Appends a grant or a withdrawal (the table is append-only). */
export async function recordVoiceConsent(tx: Tx, userId: string, granted: boolean): Promise<void> {
  await tx.execute(sql`
    INSERT INTO consents (user_id, purpose, policy_version, granted, granted_at, revoked_at, source)
    VALUES (${userId}, 'voice_audio', ${VOICE_CONSENT_POLICY}, ${granted},
            ${granted ? sql`now()` : sql`NULL`}, ${granted ? sql`NULL` : sql`now()`}, 'settings')`);
}
