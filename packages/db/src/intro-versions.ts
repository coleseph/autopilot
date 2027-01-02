/**
 * Saved introduction answers (T-846). Reads and writes run inside the user's RLS transaction. A
 * drafted version keeps its cited fact ids (checked against the person's own facts in SQL, because a
 * foreign key ignores RLS); an edit is a new row holding the person's own text with no citations,
 * so history is kept and an edit is never mistaken for a model draft. Pure data access.
 */
import { sql } from 'drizzle-orm';
import { spokenSeconds, type IntroKind } from '@autopilot/core';
import type { TraceOrigin } from '@autopilot/contracts';
import { enqueueOutbox } from './outbox.js';
import { textArray, uuidArray } from './sql-arrays.js';
import type { Tx } from './tx.js';

export const INTRO_VERSIONS_PER_PROFILE = 20;
export const INTRO_PROFILE_MAX_CHARS = 40;
export const INTRO_TEXT_MAX_CHARS = 4_000;

export interface IntroPieceRow {
  readonly text: string;
  readonly factIds: readonly string[];
  readonly own?: boolean;
}

export interface IntroVersionRow {
  readonly id: string;
  readonly kind: IntroKind;
  readonly profileKey: string;
  readonly pieces: readonly IntroPieceRow[];
  readonly spokenText: string;
  readonly seconds: number;
  readonly factIds: readonly string[];
  readonly edited: boolean;
  readonly promptVersion: string | null;
  readonly createdAt: string;
}

type Raw = {
  id: string;
  kind: IntroKind;
  profile_key: string;
  pieces: IntroPieceRow[];
  spoken_text: string;
  seconds: number;
  fact_ids: string[];
  edited: boolean;
  prompt_version: string | null;
  created_at: string | Date;
};

const toRow = (r: Raw): IntroVersionRow => ({
  id: r.id,
  kind: r.kind,
  profileKey: r.profile_key,
  pieces: r.pieces,
  spokenText: r.spoken_text,
  seconds: r.seconds,
  factIds: r.fact_ids,
  edited: r.edited,
  promptVersion: r.prompt_version,
  createdAt: new Date(r.created_at).toISOString(),
});

const COLS = sql.raw(
  'id, kind, profile_key, pieces, spoken_text, seconds, fact_ids, edited, prompt_version, created_at',
);

export interface SaveIntro {
  readonly kind: IntroKind;
  readonly profileKey: string;
  readonly pieces: readonly IntroPieceRow[];
  readonly promptVersion: string;
}

export type IntroSaveRefusal = 'invalid' | 'facts_not_yours' | 'full';

export class IntroSaveError extends Error {
  constructor(readonly reason: IntroSaveRefusal) {
    super(`intro version refused: ${reason}`);
  }
}

const cleanProfile = (s: string): string => s.replace(/\s+/gu, ' ').trim();

async function insert(
  tx: Tx,
  userId: string,
  v: {
    kind: IntroKind;
    profileKey: string;
    pieces: readonly IntroPieceRow[];
    edited: boolean;
    promptVersion: string | null;
  },
): Promise<IntroVersionRow> {
  const profileKey = cleanProfile(v.profileKey);
  const spoken = v.pieces
    .map((p) => p.text.trim())
    .join(' ')
    .trim();
  if (
    profileKey === '' ||
    profileKey.length > INTRO_PROFILE_MAX_CHARS ||
    spoken === '' ||
    spoken.length > INTRO_TEXT_MAX_CHARS
  )
    throw new IntroSaveError('invalid');
  const factIds = [...new Set(v.pieces.flatMap((p) => p.factIds))].sort();
  const count = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM intro_versions
     WHERE user_id = ${userId} AND kind = ${v.kind} AND profile_key = ${profileKey}`);
  if ((count.rows[0]?.n ?? 0) >= INTRO_VERSIONS_PER_PROFILE) throw new IntroSaveError('full');
  const r = await tx.execute<Raw>(sql`
    INSERT INTO intro_versions (user_id, kind, profile_key, pieces, spoken_text, seconds, fact_ids,
                                edited, prompt_version)
    SELECT ${userId}, ${v.kind}, ${profileKey}, ${JSON.stringify(v.pieces)}::jsonb, ${spoken},
           ${Math.max(1, spokenSeconds(spoken))}, ${uuidArray(factIds)}, ${v.edited},
           ${v.promptVersion}
     WHERE NOT EXISTS (
             SELECT unnest(${uuidArray(factIds)})
             EXCEPT
             SELECT f.id FROM experience_facts f WHERE f.user_id = ${userId})
    RETURNING ${COLS}`);
  const row = r.rows[0];
  if (row === undefined) throw new IntroSaveError('facts_not_yours');
  return toRow(row);
}

/** A checked model draft. The caller passes what `checkIntro` kept, never raw model output. */
export function saveIntroDraft(tx: Tx, userId: string, v: SaveIntro): Promise<IntroVersionRow> {
  return insert(tx, userId, { ...v, edited: false });
}

/** The person's edit of a saved version: a new row of their own words, the old one kept. */
export async function saveIntroEdit(
  tx: Tx,
  userId: string,
  fromId: string,
  text: string,
): Promise<IntroVersionRow | null> {
  const from = await tx.execute<Pick<Raw, 'kind' | 'profile_key'>>(sql`
    SELECT kind, profile_key FROM intro_versions WHERE id = ${fromId} AND user_id = ${userId}`);
  const f = from.rows[0];
  if (f === undefined) return null;
  return insert(tx, userId, {
    kind: f.kind,
    profileKey: f.profile_key,
    pieces: [{ text: text.trim(), factIds: [], own: true }],
    edited: true,
    promptVersion: null,
  });
}

export async function listIntroVersions(
  tx: Tx,
  userId: string,
  filter: { readonly kind?: IntroKind; readonly profileKey?: string } = {},
): Promise<IntroVersionRow[]> {
  const r = await tx.execute<Raw>(sql`
    SELECT ${COLS} FROM intro_versions
     WHERE user_id = ${userId}
       AND (${filter.kind ?? null}::text IS NULL OR kind = ${filter.kind ?? null})
       AND (${filter.profileKey ?? null}::text IS NULL OR profile_key = ${filter.profileKey ?? null})
     ORDER BY created_at DESC, id DESC LIMIT 200`);
  return r.rows.map(toRow);
}

export async function deleteIntroVersion(tx: Tx, userId: string, id: string): Promise<boolean> {
  const r = await tx.execute<{ id: string }>(sql`
    DELETE FROM intro_versions WHERE id = ${id} AND user_id = ${userId} RETURNING id`);
  return r.rows.length > 0;
}

export type IntroRequestStatus = 'queued' | 'ready' | 'off_length' | 'refused' | 'failed';

export interface IntroRequestRow {
  readonly id: string;
  readonly kind: IntroKind;
  readonly profileKey: string;
  readonly jobId: string | null;
  readonly status: IntroRequestStatus;
  /** A fixed reason code from the builder, never text. */
  readonly refusal: string | null;
  readonly versionId: string | null;
  readonly createdAt: string;
}

type RawRequest = {
  id: string;
  kind: IntroKind;
  profile_key: string;
  job_id: string | null;
  status: IntroRequestStatus;
  refusal: string | null;
  version_id: string | null;
  created_at: string | Date;
};

const toRequest = (r: RawRequest): IntroRequestRow => ({
  id: r.id,
  kind: r.kind,
  profileKey: r.profile_key,
  jobId: r.job_id,
  status: r.status,
  refusal: r.refusal,
  versionId: r.version_id,
  createdAt: new Date(r.created_at).toISOString(),
});

const REQUEST_COLS = sql.raw(
  'id, kind, profile_key, job_id, status, refusal, version_id, created_at',
);

/** At most this many requests wait at once for one person. */
export const INTRO_OPEN_REQUESTS_MAX = 3;

/**
 * Writes a request. The caller has already passed the words through the S3 screen. Returns null
 * when the person already has too many waiting. The words stay on the row only until the worker
 * finishes. Enqueuing the outbox row is the caller's next step in the same transaction.
 */
export async function createIntroRequest(
  tx: Tx,
  userId: string,
  r: {
    readonly kind: IntroKind;
    readonly profileKey: string;
    readonly jobId: string | null;
    readonly ownWords: readonly string[];
  },
): Promise<IntroRequestRow | null> {
  const profileKey = cleanProfile(r.profileKey);
  if (profileKey === '' || profileKey.length > INTRO_PROFILE_MAX_CHARS)
    throw new IntroSaveError('invalid');
  const out = await tx.execute<RawRequest>(sql`
    INSERT INTO intro_requests (user_id, kind, profile_key, job_id, own_words)
    SELECT ${userId}, ${r.kind}, ${profileKey}, ${r.jobId}::uuid, ${textArray(r.ownWords)}
     WHERE (SELECT count(*) FROM intro_requests
             WHERE user_id = ${userId} AND status = 'queued') < ${INTRO_OPEN_REQUESTS_MAX}
    RETURNING ${REQUEST_COLS}`);
  const row = out.rows[0];
  return row === undefined ? null : toRequest(row);
}

/** What the worker needs, including the words. Null when the request is gone or already done. */
export async function loadQueuedIntroRequest(
  tx: Tx,
  userId: string,
  requestId: string,
): Promise<(IntroRequestRow & { readonly ownWords: readonly string[] }) | null> {
  const r = await tx.execute<RawRequest & { own_words: string[] }>(sql`
    SELECT ${REQUEST_COLS}, own_words FROM intro_requests
     WHERE id = ${requestId} AND user_id = ${userId} AND status = 'queued'`);
  const row = r.rows[0];
  return row === undefined ? null : { ...toRequest(row), ownWords: row.own_words };
}

/**
 * Locks the request row while it is still queued; false when it is gone or already closed. The
 * worker takes this first in its save transaction, so two runs for one request never both save a
 * version: the second one waits here, then finds the request closed and stops.
 */
export async function lockQueuedIntroRequest(
  tx: Tx,
  userId: string,
  requestId: string,
): Promise<boolean> {
  const r = await tx.execute<{ id: string }>(sql`
    SELECT id FROM intro_requests
     WHERE id = ${requestId} AND user_id = ${userId} AND status = 'queued' FOR UPDATE`);
  return r.rows.length > 0;
}

/** Closes a request and clears the person's words from it. */
export async function completeIntroRequest(
  tx: Tx,
  userId: string,
  requestId: string,
  done: {
    readonly status: Exclude<IntroRequestStatus, 'queued'>;
    readonly refusal: string | null;
    readonly versionId: string | null;
  },
): Promise<void> {
  await tx.execute(sql`
    UPDATE intro_requests
       SET status = ${done.status}, refusal = ${done.refusal}, version_id = ${done.versionId}::uuid,
           own_words = '{}'::text[]
     WHERE id = ${requestId} AND user_id = ${userId} AND status = 'queued'`);
}

/**
 * Closes a request whose workflow gave up (the model was down, or the run kept failing): the words
 * are cleared and the person is told it did not come out. Nothing says why, and no text is kept.
 */
export const failIntroRequest = (tx: Tx, userId: string, requestId: string): Promise<void> =>
  completeIntroRequest(tx, userId, requestId, { status: 'failed', refusal: null, versionId: null });

/** Removes a finished request from the person's list; a request still being written stays. */
export async function dismissIntroRequest(
  tx: Tx,
  userId: string,
  requestId: string,
): Promise<boolean> {
  const r = await tx.execute<{ id: string }>(sql`
    DELETE FROM intro_requests
     WHERE id = ${requestId} AND user_id = ${userId} AND status <> 'queued' RETURNING id`);
  return r.rows.length > 0;
}

/** The person's recent requests, newest first, without their words. */
export async function listIntroRequests(tx: Tx, userId: string): Promise<IntroRequestRow[]> {
  const r = await tx.execute<RawRequest>(sql`
    SELECT ${REQUEST_COLS} FROM intro_requests
     WHERE user_id = ${userId} ORDER BY created_at DESC, id DESC LIMIT 20`);
  return r.rows.map(toRequest);
}

/** Audit row for a request, an edit or a delete. Ids and a fixed reason only, never any text. */
export async function auditIntroAction(
  tx: Tx,
  userId: string,
  action: 'intro.requested' | 'intro.edited' | 'intro.deleted' | 'intro.dismissed',
  targetType: 'intro_request' | 'intro_version',
  targetId: string,
  traceId: string,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO audit_events (user_id, actor, action, target_type, target_id, reason, trace_id)
    VALUES (${userId}, ${`user:${userId}`}, ${action}, ${targetType}, ${targetId}, 'user_request',
            ${traceId})`);
}

/** Whether the version is the person's own (for the route ownership check). */
export async function introVersionOwned(tx: Tx, userId: string, id: string): Promise<boolean> {
  const r = await tx.execute<{ id: string }>(
    sql`SELECT id FROM intro_versions WHERE id = ${id} AND user_id = ${userId}`,
  );
  return r.rows.length > 0;
}

/** Queues the worker run for a request. The key makes a re-delivered row harmless. */
export function enqueueIntroAnswer(
  tx: Tx,
  userId: string,
  requestId: string,
  trace: TraceOrigin,
): Promise<boolean> {
  return enqueueOutbox(tx, {
    userId,
    topic: 'workflow.intro_answer',
    payload: { userId, requestId },
    trace,
    idempotencyKey: `intro_answer:${requestId}`,
  });
}
