/**
 * Account deletion engine (T-210, docs/design/T-210.md section 3). Each exported function is one
 * idempotent step, so the DBOS workflow can retry any of them; `runAccountDeletion` runs them in
 * order for tests and for callers outside the engine.
 *
 *   lock -> external hooks -> objects -> consent summary -> shred + database delete + proof
 *        -> deletion ledger entry (outside the database, so a restore cannot undo the deletion)
 *
 * The database delete runs last, only after every hook and object deletion succeeded, so a failure
 * leaves the account intact and retryable. The wrapped DEK is destroyed before the row delete
 * (crypto-shred), so even a failed cascade leaves no readable S3-class data.
 */
import { consents, deletionRequests, users, auditEvents, type DataAccess } from '@autopilot/db';
import { currentTraceId } from '@autopilot/observability';
import type { UserKeyring } from '@autopilot/crypto';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { ExternalDeletionHook } from './hooks.js';
import type { DeletionLedger } from './ledger.js';

/** Object prefixes that hold a user's data (design 3.2 step 3). `{id}` is the user id. */
export const USER_OBJECT_PREFIXES = [
  'users/{id}/',
  'exports/{id}/',
  'exports-tmp/{id}/',
  'traces/{id}/',
  'audio/{id}/',
  'review/users/{id}/', // T-716 infected copies kept for review in quarantine
] as const;

export interface ObjectEraser {
  /** Deletes every object and version under the prefix; returns how many were removed. */
  deleteByPrefix(prefix: string): Promise<number>;
}

export interface DeletionDeps {
  data: DataAccess;
  keyring: Pick<UserKeyring, 'shred'>;
  objects: ObjectEraser;
  hooks: readonly ExternalDeletionHook[];
  /** Write-once record of completed deletions, read after a database restore (design 3.5). */
  ledger: DeletionLedger;
  now?: () => Date;
}

export interface ConsentSummaryItem {
  purpose: string;
  policyVersion: string;
  granted: boolean;
  grantedAt: string | null;
  revokedAt: string | null;
}

export interface DeletionProof {
  hooks: Array<{ name: string; completedAt: string }>;
  objectsDeleted: number;
  /** Consent facts kept as legal proof; never carries ip_hash (design 3.3). */
  consents: ConsentSummaryItem[];
}

export class DeletionNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeletionNotAllowedError';
  }
}

const scope = (reason: string, userId: string) => ({
  scope: 'account_deletion' as const,
  userId,
  reason,
  traceId: currentTraceId() ?? randomUUID(),
});

/**
 * Step 1. One atomic UPDATE moves a due `scheduled` (or already `running`) request to running. The
 * status predicate is re-checked under the row lock, so a cancel that commits first wins and the
 * lock finds no row; the deletion can never overwrite `cancelled`.
 */
export async function lockDeletion(
  deps: DeletionDeps,
  userId: string,
  requestId: string,
): Promise<void> {
  await deps.data.withSystemTx(scope('lock deletion', userId), async (tx) => {
    const locked = await tx
      .update(deletionRequests)
      .set({ status: 'running' })
      .where(
        and(
          eq(deletionRequests.id, requestId),
          eq(deletionRequests.userId, userId),
          inArray(deletionRequests.status, ['scheduled', 'running']),
          // The grace period is judged on the database clock; an unset or unparsable time is not due.
          sql`coalesce(${deletionRequests.scheduledFor}::timestamptz <= now(), false)`,
        ),
      )
      .returning({ id: deletionRequests.id });
    if (locked.length > 0) return;
    const [row] = await tx
      .select({ status: deletionRequests.status })
      .from(deletionRequests)
      .where(and(eq(deletionRequests.id, requestId), eq(deletionRequests.userId, userId)));
    if (row === undefined) throw new DeletionNotAllowedError('no such deletion request');
    if (row.status === 'scheduled') throw new DeletionNotAllowedError('not due');
    throw new DeletionNotAllowedError(`deletion request is ${row.status}`);
  });
}

/** Step 2. Runs every hook in order; a throwing hook stops the run and blocks the database step. */
export async function runHooks(
  deps: DeletionDeps,
  userId: string,
): Promise<DeletionProof['hooks']> {
  const done: DeletionProof['hooks'] = [];
  for (const hook of deps.hooks) {
    await hook.run(userId);
    // Ids only, and no subject user, so the row survives the cascade: the hook is named by the actor.
    await deps.data.withSystemTx(scope('record deletion hook', userId), (tx) =>
      tx.insert(auditEvents).values({
        userId: null,
        actor: `system:hook.${hook.name}`,
        action: 'account.delete.hook',
        targetType: 'user',
        targetId: userId,
        reason: 'user_request',
        traceId: currentTraceId() ?? null,
      }),
    );
    done.push({ name: hook.name, completedAt: (deps.now?.() ?? new Date()).toISOString() });
  }
  return done;
}

/** Step 3. Removes every object under the user's prefixes. */
export async function deleteUserObjects(deps: DeletionDeps, userId: string): Promise<number> {
  let total = 0;
  for (const template of USER_OBJECT_PREFIXES)
    total += await deps.objects.deleteByPrefix(template.replace('{id}', userId));
  return total;
}

/** Step 4. Reads the consent facts that become part of the proof (no ip_hash). */
export async function summariseConsents(
  deps: DeletionDeps,
  userId: string,
): Promise<ConsentSummaryItem[]> {
  return deps.data.withSystemTx(scope('summarise consents', userId), async (tx) => {
    const rows = await tx
      .select({
        purpose: consents.purpose,
        policyVersion: consents.policyVersion,
        granted: consents.granted,
        grantedAt: consents.grantedAt,
        revokedAt: consents.revokedAt,
      })
      .from(consents)
      .where(eq(consents.userId, userId));
    return rows.map((r) => ({
      purpose: r.purpose,
      policyVersion: r.policyVersion,
      granted: r.granted,
      grantedAt: r.grantedAt?.toISOString() ?? null,
      revokedAt: r.revokedAt?.toISOString() ?? null,
    }));
  });
}

/**
 * Step 5. Crypto-shred first, then in one transaction record the proof, write the audit row with
 * no subject user, and delete the users row (the FK cascade removes everything the user owns).
 */
export async function finishDeletion(
  deps: DeletionDeps,
  userId: string,
  requestId: string,
  proof: DeletionProof,
): Promise<string> {
  await deps.keyring.shred(userId);
  const completedAt = deps.now?.() ?? new Date();
  await deps.data.withSystemTx(scope('delete account', userId), async (tx) => {
    const done = await tx
      .update(deletionRequests)
      .set({ status: 'completed', completedAt, proof })
      .where(and(eq(deletionRequests.id, requestId), eq(deletionRequests.status, 'running')))
      .returning({ id: deletionRequests.id });
    // Rolls the whole transaction back (nothing is deleted) unless the request is still running.
    if (done.length === 0) throw new DeletionNotAllowedError('deletion request is not running');
    await tx.insert(auditEvents).values({
      userId: null,
      actor: 'system:account_deletion',
      action: 'account.delete.complete',
      targetType: 'user',
      targetId: userId,
      reason: 'user_request',
      traceId: currentTraceId() ?? null,
    });
    await tx.delete(users).where(eq(users.id, userId));
  });
  return completedAt.toISOString();
}

/**
 * Step 6. Writes the ledger entry. A separate step so a crash after the database commit retries
 * only this put (the workflow checkpoints `completedAt`); the entry is idempotent.
 */
export async function recordDeletion(
  deps: DeletionDeps,
  userId: string,
  requestId: string,
  completedAt: string,
): Promise<void> {
  await deps.ledger.record({ userId, requestId, completedAt });
}

/** Marks the request failed (after retries are exhausted); the account stays as it was. */
export async function failDeletion(
  deps: DeletionDeps,
  userId: string,
  requestId: string,
): Promise<void> {
  await deps.data.withSystemTx(scope('fail deletion', userId), (tx) =>
    tx.update(deletionRequests).set({ status: 'failed' }).where(eq(deletionRequests.id, requestId)),
  );
}

export async function runAccountDeletion(
  deps: DeletionDeps,
  userId: string,
  requestId: string,
): Promise<DeletionProof> {
  await lockDeletion(deps, userId, requestId);
  const hooks = await runHooks(deps, userId);
  const objectsDeleted = await deleteUserObjects(deps, userId);
  const consentSummary = await summariseConsents(deps, userId);
  const proof: DeletionProof = { hooks, objectsDeleted, consents: consentSummary };
  const completedAt = await finishDeletion(deps, userId, requestId, proof);
  await recordDeletion(deps, userId, requestId, completedAt);
  return proof;
}
