/**
 * Auto runner attempts (T-409 sections 3, 6, 7, 11). One row per attempt; the one-time token is
 * `<user id>.<attempt id>.<secret>` and only the sha256 of the whole token is stored.
 *
 * - The worker (`withSystemTx`, user subject `workflow_step`) issues the attempt and closes it.
 * - The attempt API reads the user id out of the token, opens that user's RLS scope
 *   (`withUserTx`) and matches the hash. A forged claim reaches only that user's rows and still
 *   needs the secret, so nothing here is a definer function or a new gate.
 * - Every step is one conditional UPDATE: it matches only the expected state and an unexpired,
 *   matching token, so a replay, a wrong token and an expired token all look the same (null).
 * - State only moves forward (trigger in migration 0044). After `submit_intent` the attempt can
 *   only settle: the click may have happened, so it is never retried.
 * - An attempt has a channel (T-957): the runner's own, or the person's browser extension. The
 *   extension reaches `submit_intent` only through `permit_issued` (send-permits.ts); the guard
 *   trigger gives each channel its own path. Pass a pairing to the readers below and only an
 *   attempt of that browser matches.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { uuidv7 } from '@autopilot/crypto';
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { attemptTraces, autoAttempts } from './schema/applying.js';
import type { Tx } from './tx.js';

export const ATTEMPT_TTL_SECONDS = 15 * 60;

export const ATTEMPT_STATES = [
  'issued',
  'bundle_served',
  'permit_issued',
  'submit_intent',
  'settled',
  'expired',
] as const;
export type AttemptState = (typeof ATTEMPT_STATES)[number];
export type AttemptChannel = 'runner' | 'extension';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const TOKEN_RE = new RegExp(`^(${UUID})\\.(${UUID})\\.([A-Za-z0-9_-]{43})$`);

export interface AttemptToken {
  readonly token: string;
  readonly hash: string;
  readonly attemptId: string;
}

export function hashAttemptToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** A fresh token for one attempt. The secret is 256 random bits. */
export function newAttemptToken(userId: string): AttemptToken {
  const attemptId = uuidv7();
  const token = `${userId}.${attemptId}.${randomBytes(32).toString('base64url')}`;
  return { token, hash: hashAttemptToken(token), attemptId };
}

export interface ParsedAttemptToken {
  readonly userId: string;
  readonly attemptId: string;
  readonly hash: string;
  /** The calling browser, from its access token (T-957); absent for the runner. */
  readonly pairingId?: string;
}

/** Splits a presented token. The user id is a claim only: `claimBundle` and friends verify it. */
export function parseAttemptToken(token: string): ParsedAttemptToken | null {
  const m = TOKEN_RE.exec(token);
  if (m === null) return null;
  return { userId: m[1] as string, attemptId: m[2] as string, hash: hashAttemptToken(token) };
}

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

export class AttemptActiveError extends Error {
  constructor(readonly applicationId: string) {
    super(`application ${applicationId} already has an active Auto attempt`);
    this.name = 'AttemptActiveError';
  }
}

export class AttemptApplicationError extends Error {
  constructor(readonly applicationId: string) {
    super(`application ${applicationId} not found`);
    this.name = 'AttemptApplicationError';
  }
}

export interface IssueAttemptInput {
  readonly userId: string;
  readonly applicationId: string;
  readonly targetHost: string;
  readonly token: AttemptToken;
  readonly ttlSeconds?: number;
  /** The paired browser that will run it (T-957). Absent: a runner attempt. */
  readonly pairingId?: string;
}

/**
 * Records an issued attempt: the worker for the runner, the API for the extension (the app role may
 * insert no other channel, migration t957_extension_sends). Throws AttemptApplicationError when the application is not
 * the user's (a foreign key check ignores RLS, so ownership is checked here, in the same
 * transaction) and AttemptActiveError when an attempt is already open for the application, or, for
 * the extension, for the person. The lifetime is capped at
 * 15 minutes whatever the caller asks for.
 */
export async function issueAttempt(tx: Tx, input: IssueAttemptInput): Promise<string> {
  const ttl = Math.min(input.ttlSeconds ?? ATTEMPT_TTL_SECONDS, ATTEMPT_TTL_SECONDS);
  const owned = await tx.execute<{ ok: number }>(
    sql`SELECT 1 AS ok FROM applications WHERE id = ${input.applicationId} AND user_id = ${input.userId}`,
  );
  if (owned.rows.length === 0) throw new AttemptApplicationError(input.applicationId);
  const rows = await tx
    .insert(autoAttempts)
    .values({
      id: input.token.attemptId,
      userId: input.userId,
      applicationId: input.applicationId,
      tokenHash: input.token.hash,
      targetHost: input.targetHost,
      ...(input.pairingId === undefined
        ? {}
        : { channel: 'extension', pairingId: input.pairingId }),
      expiresAt: sql`now() + make_interval(secs => ${ttl})`,
    })
    .onConflictDoNothing()
    .returning({ id: autoAttempts.id });
  const id = rows[0]?.id;
  if (id === undefined) throw new AttemptActiveError(input.applicationId);
  return id;
}

export interface AttemptIdentity {
  readonly attemptId: string;
  readonly userId: string;
  readonly applicationId: string;
  readonly targetHost: string;
}

const IDENTITY = {
  attemptId: autoAttempts.id,
  userId: autoAttempts.userId,
  applicationId: autoAttempts.applicationId,
  targetHost: autoAttempts.targetHost,
};

/** Without a pairing only a runner attempt matches: neither credential opens the other's attempt. */
function tokenMatches(p: ParsedAttemptToken) {
  return and(
    eq(autoAttempts.id, p.attemptId),
    eq(autoAttempts.userId, p.userId),
    eq(autoAttempts.tokenHash, p.hash),
    p.pairingId === undefined
      ? isNull(autoAttempts.pairingId)
      : eq(autoAttempts.pairingId, p.pairingId),
  );
}

/** issued -> bundle_served. Single use: a second call returns null. */
export async function claimBundle(
  tx: Tx,
  token: ParsedAttemptToken,
): Promise<AttemptIdentity | null> {
  const rows = await tx
    .update(autoAttempts)
    .set({ state: 'bundle_served' })
    .where(
      and(
        tokenMatches(token),
        eq(autoAttempts.state, 'issued'),
        gt(autoAttempts.expiresAt, sql`now()`),
      ),
    )
    .returning(IDENTITY);
  return rows[0] ?? null;
}

const live = (tx: Tx, token: ParsedAttemptToken, expect: AttemptState) =>
  tx
    .select(IDENTITY)
    .from(autoAttempts)
    .where(
      and(
        tokenMatches(token),
        eq(autoAttempts.state, expect),
        gt(autoAttempts.expiresAt, sql`now()`),
      ),
    );

/**
 * The attempt, if the token matches and it is in `expect` and unexpired. Read-only: used before
 * the click gate to open the user's scope and lock the application.
 */
export async function peekAttempt(
  tx: Tx,
  token: ParsedAttemptToken,
  expect: AttemptState,
): Promise<AttemptIdentity | null> {
  return (await live(tx, token, expect))[0] ?? null;
}

/** The same, and nobody else moves the attempt until the transaction ends. */
export async function lockAttempt(
  tx: Tx,
  token: ParsedAttemptToken,
  expect: AttemptState,
): Promise<AttemptIdentity | null> {
  return (await live(tx, token, expect).for('update'))[0] ?? null;
}

/**
 * bundle_served (runner) or permit_issued (extension) -> submit_intent, in the same transaction as the
 * lane re-check and `start_submit`.
 */
export async function beginSubmitIntent(
  tx: Tx,
  token: ParsedAttemptToken,
): Promise<AttemptIdentity | null> {
  const rows = await tx
    .update(autoAttempts)
    .set({ state: 'submit_intent', submitIntentAt: sql`now()` })
    .where(
      and(
        tokenMatches(token),
        eq(autoAttempts.state, token.pairingId === undefined ? 'bundle_served' : 'permit_issued'),
        gt(autoAttempts.expiresAt, sql`now()`),
      ),
    )
    .returning(IDENTITY);
  return rows[0] ?? null;
}

/**
 * bundle_served | permit_issued | submit_intent -> settled with the reported result. Not bounded by expiry: a
 * runner that clicked must be able to report even if it ran past the token's 15 minutes.
 */
export async function settleWithToken(
  tx: Tx,
  token: ParsedAttemptToken,
  result: unknown,
): Promise<(AttemptIdentity & { readonly hadIntent: boolean }) | null> {
  const prior = await tx
    .select({ state: autoAttempts.state })
    .from(autoAttempts)
    .where(tokenMatches(token));
  const was = prior[0]?.state;
  if (was !== 'bundle_served' && was !== 'permit_issued' && was !== 'submit_intent') return null;
  const rows = await tx
    .update(autoAttempts)
    .set({ state: 'settled', result, settledAt: sql`now()` })
    .where(and(tokenMatches(token), eq(autoAttempts.state, was)))
    .returning(IDENTITY);
  const row = rows[0];
  return row === undefined ? null : { ...row, hadIntent: was === 'submit_intent' };
}

export interface AttemptRow extends AttemptIdentity {
  readonly state: AttemptState;
  readonly submitIntentAt: Date | null;
  readonly taskArn: string | null;
  readonly result: unknown;
  readonly expiresAt: Date;
}

export async function getAttempt(tx: Tx, attemptId: string): Promise<AttemptRow | null> {
  const rows = await tx
    .select({
      ...IDENTITY,
      state: autoAttempts.state,
      submitIntentAt: autoAttempts.submitIntentAt,
      taskArn: autoAttempts.taskArn,
      result: autoAttempts.result,
      expiresAt: autoAttempts.expiresAt,
    })
    .from(autoAttempts)
    .where(eq(autoAttempts.id, attemptId));
  const row = rows[0];
  return row === undefined ? null : { ...row, state: row.state as AttemptState };
}

/** Worker: remembers the runner task so the stop event can be matched to the attempt. */
export async function recordTask(tx: Tx, attemptId: string, taskArn: string): Promise<void> {
  await tx
    .update(autoAttempts)
    .set({ taskArn })
    .where(
      and(eq(autoAttempts.id, attemptId), inArray(autoAttempts.state, ['issued', 'bundle_served'])),
    );
}

/**
 * Worker: closes an attempt nobody reported on. Before the click (`issued`, `bundle_served` or
 * `permit_issued`) it expires; after the click (`submit_intent`) it settles with `result`, which
 * the caller marks as an unknown outcome. Returns the state it ended in, or null if it was
 * already final. `result` may depend on that state: a caller that read the attempt before may be
 * late, so the row is locked here and only the answer says what happened.
 */
export async function closeAttempt(
  tx: Tx,
  attemptId: string,
  result: object | ((to: 'expired' | 'settled') => object),
): Promise<'expired' | 'settled' | null> {
  const [row] = await tx
    .select({ state: autoAttempts.state })
    .from(autoAttempts)
    .where(eq(autoAttempts.id, attemptId))
    .for('update');
  if (row === undefined || row.state === 'settled' || row.state === 'expired') return null;
  const to = row.state === 'submit_intent' ? 'settled' : 'expired';
  await tx
    .update(autoAttempts)
    .set({
      state: to,
      result: typeof result === 'function' ? result(to) : result,
      settledAt: sql`now()`,
    })
    .where(eq(autoAttempts.id, attemptId));
  return to;
}

export interface ActiveAttempt {
  readonly attemptId: string;
  readonly state: AttemptState;
  readonly taskArn: string | null;
  readonly channel: AttemptChannel;
}

const ACTIVE_STATES: readonly AttemptState[] = [
  'issued',
  'bundle_served',
  'permit_issued',
  'submit_intent',
];

/** The application's open attempt on either channel, if any. */
export async function activeAttemptOf(
  tx: Tx,
  applicationId: string,
): Promise<ActiveAttempt | null> {
  const rows = await tx
    .select({
      attemptId: autoAttempts.id,
      state: autoAttempts.state,
      taskArn: autoAttempts.taskArn,
      channel: autoAttempts.channel,
    })
    .from(autoAttempts)
    .where(
      and(
        eq(autoAttempts.applicationId, applicationId),
        inArray(autoAttempts.state, [...ACTIVE_STATES]),
      ),
    );
  const row = rows[0];
  return row === undefined
    ? null
    : {
        ...row,
        state: row.state as AttemptState,
        channel: row.channel as AttemptChannel,
      };
}

/** When the attempt was issued: the runner trace's start (the report time is not). */
export async function attemptStartedAt(tx: Tx, attemptId: string): Promise<Date | null> {
  const rows = await tx
    .select({ at: autoAttempts.createdAt })
    .from(autoAttempts)
    .where(eq(autoAttempts.id, attemptId));
  return rows[0]?.at ?? null;
}

export type RunnerOutcome =
  'submitted' | 'refused' | 'challenge' | 'aborted' | 'failed' | 'unknown';

/**
 * One `attempt_traces` row for a runner attempt. Its `challenge_detected` is what the lane policy
 * reads for the 30-day board cooldown (T-310). The encrypted trace object arrives with the trace
 * work, so `trace_file_id` stays empty for now.
 */
export async function recordRunnerTrace(
  tx: Tx,
  row: {
    readonly userId: string;
    readonly applicationId: string;
    readonly outcome: RunnerOutcome;
    readonly challengeDetected: boolean;
    readonly startedAt: Date;
    /** Where it ran; the runner when absent. */
    readonly runtime?: AttemptChannel;
  },
): Promise<void> {
  await tx.insert(attemptTraces).values({
    userId: row.userId,
    applicationId: row.applicationId,
    runtime: row.runtime ?? 'runner',
    outcome: row.outcome,
    challengeDetected: row.challengeDetected,
    startedAt: row.startedAt,
    endedAt: new Date(),
  });
}
