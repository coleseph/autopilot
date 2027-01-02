/**
 * Request-scoped tenant isolation (T-102).
 *
 * The only ways application code touches the database:
 * - `withUserTx(db, userId, fn, role?)`: one transaction as `autopilot_app` (or `autopilot_worker`
 *   for the workers, see USER_TX_ROLES) with
 *   `app.user_id` set transaction-locally (SET LOCAL semantics), so RLS limits
 *   every statement to that user's rows.
 * - `withSystemTx(db, request, fn)`: one transaction as `autopilot_worker` for a
 *   scope from the closed list in scopes.ts. Scopes that act for a user must
 *   name them; every use writes an audit event in the same transaction.
 *
 * - `withSystemTxIfAny(db, request, fn, count)`: the same, audited only when `count` of
 *   the result is above zero (polling claims, T-711).
 * - `withGlobalReadTx(db, fn)`: one read-only transaction as `autopilot_app` with no
 *   user, for global tables (feature_flags): RLS hides every user row.
 * - `withOpsTx(db, request, fn)`: one transaction as `autopilot_ops` with scope
 *   `ops_switch`, for the operator CLIs; the connection's login must be a member of
 *   autopilot_ops (only `autopilot_ops_login` is, migration 0047).
 *
 * - `withEmployerTx(db, scope, fn)`: one transaction as `autopilot_employer` (T-965) with
 *   `app.employer_user_id` set, and `app.employer_org_id` only after the database confirmed a live
 *   membership. The only code that sets the employer settings (lint).
 *
 * - `withVerifierTx(db, fn)`: one transaction as `autopilot_verifier` (T-966), the employer
 *   verification worker. It has no employer or candidate grants and no scope settings; its
 *   connection's login must be a member of the role (`autopilot_verifier_login`).
 *
 * - `withListingTx(db, fn)`: one transaction as `autopilot_listing` (T-968), the worker that checks
 *   and lists employer jobs. It reads checking and listed jobs and writes through definers only.
 *
 * - `withGuestTx(db, guestId, fn)`: one transaction as `autopilot_guest` (T-863) with `app.guest_id`
 *   set: a visitor without an account and their one row, nothing else in the database.
 *
 * - `withClaimTx(db, ids, take, write)`: the one transaction that starts as a visitor and ends as a user
 *   (T-869): `take` as `autopilot_guest`, then `write` as `autopilot_app`, and never back.
 *
 * Rules: no third-party I/O inside either callback (lint rule
 * `autopilot/no-io-in-db-tx`, plus `assertNotInDbTx()` for I/O helpers), no
 * nesting, and `app.user_id` / `app.system_scope` are set nowhere else (lint).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';
import { ORG_ROLES, type OrgRole, type TraceOrigin } from '@autopilot/contracts';
import type { Database } from './client.js';
import { auditEvents } from './schema/platform.js';
import {
  isSystemScope,
  SYSTEM_SCOPES,
  type SubjectlessScope,
  type SystemScope,
  type UserSubjectScope,
} from './scopes.js';

export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export type DbScope =
  | { readonly kind: 'user'; readonly userId: string }
  | { readonly kind: 'system'; readonly scope: SystemScope; readonly userId: string | null }
  | { readonly kind: 'global_read' }
  | { readonly kind: 'ops' }
  | { readonly kind: 'listing' }
  | { readonly kind: 'employer'; readonly employerUserId: string; readonly orgId: string | null }
  | { readonly kind: 'verifier' }
  | { readonly kind: 'guest' }
  | { readonly kind: 'start_count' };

export type SystemTxRequest =
  | {
      readonly scope: UserSubjectScope;
      readonly userId: string;
      readonly reason: string;
      readonly trace: TraceOrigin;
    }
  | {
      readonly scope: SubjectlessScope;
      readonly userId?: never;
      readonly reason: string;
      readonly trace: TraceOrigin;
    };

export class TenantScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantScopeError';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const storage = new AsyncLocalStorage<DbScope>();
const userTx = new AsyncLocalStorage<{ readonly userId: string; readonly tx: Tx }>();

/**
 * Callbacks queued by `afterCommit` in the open transaction (T-718 §4.1). They run once the
 * transaction has committed, outside it, and are dropped if it rolls back.
 */
const commitQueue = new AsyncLocalStorage<(() => void)[]>();

/**
 * Runs `cb` after the enclosing withUserTx / withSystemTx / withGlobalReadTx / withOpsTx commits,
 * never when it rolls back. For observers only (metrics): `cb` must not throw or do I/O, and an
 * error in it is swallowed. Outside those wrappers there is nothing to wait for, so `cb` is dropped
 * and false is returned. A savepoint that rolls back inside a committed transaction still runs it.
 */
export function afterCommit(cb: () => void): boolean {
  const queue = commitQueue.getStore();
  if (queue === undefined) return false;
  queue.push(cb);
  return true;
}

async function committed<T>(run: () => Promise<T>): Promise<T> {
  const queue: (() => void)[] = [];
  const result = await commitQueue.run(queue, run);
  for (const cb of queue) {
    try {
      cb();
    } catch {
      // An observer never fails a transaction that has already committed.
    }
  }
  return result;
}

function assertUuid(value: unknown, what: string): asserts value is string {
  if (typeof value !== 'string' || !UUID.test(value))
    throw new TenantScopeError(`${what} must be a UUID`);
}

function assertNotNested(): void {
  const open = storage.getStore();
  if (open) throw new TenantScopeError(`a ${open.kind} transaction is already open; do not nest`);
}

/** The scope of the database transaction running in this async context, if any. */
export function currentDbScope(): DbScope | undefined {
  return storage.getStore();
}

/** Call from any third-party I/O helper: throws when used inside withUserTx/withSystemTx. */
export function assertNotInDbTx(operation: string): void {
  const open = storage.getStore();
  if (open) {
    throw new TenantScopeError(
      `${operation} is third-party I/O and must not run inside a ${open.kind} transaction`,
    );
  }
}

/**
 * The roles a user transaction may run as, a closed list. The API connects as a member of
 * `autopilot_app`. The worker logins are members of `autopilot_worker` only (migration 0057) and
 * cannot SET ROLE `autopilot_app`, so workers run user transactions as `autopilot_worker`, whose
 * policies key on `app_current_user_id()` exactly as the app role's do. The Gmail fleet runs as
 * `autopilot_gmail` (CO-28) and the sorter of employers' replies as `autopilot_mail` (T-1014): narrow
 * group roles of their own, with parallel policies of the same shape.
 */
export const USER_TX_ROLES = [
  'autopilot_app',
  'autopilot_worker',
  'autopilot_gmail',
  'autopilot_mail',
] as const;
export type UserTxRole = (typeof USER_TX_ROLES)[number];

export async function withUserTx<T>(
  db: Database,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
  role: UserTxRole = 'autopilot_app',
): Promise<T> {
  assertUuid(userId, 'userId');
  if (!(USER_TX_ROLES as readonly string[]).includes(role))
    throw new TenantScopeError(`${role} is not a user transaction role`);
  assertNotNested();
  return committed(() =>
    storage.run({ kind: 'user', userId }, () =>
      db.transaction(async (tx) => {
        // One round trip (T-715): the role and the tenant id are both transaction-local.
        await tx.execute(
          sql`SELECT set_config('role', ${role}, true), set_config('app.user_id', ${userId}, true)`,
        );
        // The open transaction is kept apart from the public scope so a same-user reader (the AI
        // consent check, T-924) can use it instead of taking a second connection. Only
        // `currentUserTx` hands it out.
        return userTx.run({ userId, tx }, () => fn(tx));
      }),
    ),
  );
}

/**
 * The open user transaction of this async context, only when it belongs to `userId`. For a reader
 * that must not take a second connection while the caller already holds one (T-924 consent check).
 * Never returns another user's transaction, a system transaction or a closed one.
 */
export function currentUserTx(userId: string): Tx | undefined {
  const open = userTx.getStore();
  return open?.userId === userId && storage.getStore()?.kind === 'user' ? open.tx : undefined;
}

/**
 * The roles a system transaction may run as, a closed list. Workers run as `autopilot_worker`. The
 * API login is not a member of it (`app.system_scope` is caller-settable, so membership would
 * hand the API every worker scope); it holds `autopilot_api_system` instead (migration 0084), a
 * role whose policies name only API_SYSTEM_SCOPES.
 */
export const SYSTEM_TX_ROLES = [
  'autopilot_worker',
  'autopilot_api_system',
  'autopilot_gmail',
  'autopilot_mail',
] as const;
export type SystemTxRole = (typeof SYSTEM_TX_ROLES)[number];

/**
 * The scopes the API process uses, a closed tuple. `withSystemTx` refuses any other scope for
 * `autopilot_api_system` before touching the database, and every policy `TO autopilot_api_system`
 * must name only these (catalog test). Adding a scope is a reviewed edit here and in a migration.
 */
export const API_SYSTEM_SCOPES = [
  'account_deletion',
  'audit_auth_anon',
  'auth_identity',
  'billing_customer_lookup',
  'billing_sync',
  'contact_optout',
  'gmail_mailbox_lookup',
  'gmail_sync',
  'llm_guest',
  'notification_unsubscribe',
] as const satisfies readonly SystemScope[];

/** Per-role scope allow-lists; a role not listed may use every scope. */
export const SYSTEM_ROLE_SCOPES: Readonly<Record<SystemTxRole, readonly SystemScope[] | null>> = {
  autopilot_worker: null,
  autopilot_api_system: API_SYSTEM_SCOPES,
  // The Gmail fleet's role (CO-28): a scope it has no policy for finds no rows, so no allow-list here;
  // gmail-group.int.test.ts proves exactly which scopes its policies name.
  autopilot_gmail: null,
  autopilot_mail: ['job_mail', 'job_mail_lookup'],
};

function validateSystemRequest(request: SystemTxRequest, role: SystemTxRole): string | null {
  const { scope } = request as { scope: string };
  if (!isSystemScope(scope)) throw new TenantScopeError(`unknown system scope ${scope}`);
  const allowed = SYSTEM_ROLE_SCOPES[role];
  if (allowed !== null && !allowed.includes(scope))
    throw new TenantScopeError(`scope ${scope} is not allowed for role ${role}`);
  if (request.reason.trim() === '')
    throw new TenantScopeError('a system transaction needs a reason');
  const userId = (request as { userId?: unknown }).userId;
  if (SYSTEM_SCOPES[scope].subject === 'user') {
    assertUuid(userId, `scope ${scope} acts for one user; userId`);
    return userId;
  }
  if (userId !== undefined) throw new TenantScopeError(`scope ${scope} has no subject user`);
  return null;
}

export async function withSystemTx<T>(
  db: Database,
  request: SystemTxRequest,
  fn: (tx: Tx) => Promise<T>,
  role: SystemTxRole = 'autopilot_worker',
): Promise<T> {
  return runSystemTx(db, request, fn, null, role);
}

/**
 * Scopes allowed to skip the audit row on an empty poll (T-711). A closed list: adding a scope is
 * a reviewed edit here. Every scope on it must only claim rows, so a poll that claims none has
 * touched nothing.
 */
export const POLLING_SCOPES = [
  'outbox_drain',
  'job_scheduler',
  'worker_slots',
  // T-1014: mail to an address nobody has touches no person.
  'job_mail_lookup',
] as const;
export type PollingScope = (typeof POLLING_SCOPES)[number];
export type PollingTxRequest = SystemTxRequest & { readonly scope: PollingScope };

/**
 * Like `withSystemTx`, but the `system_scope.use` audit row is written after `fn`, and only when
 * `count(result)` is above zero; its reason carries the count (T-711). Only for the polling scopes
 * above (type and runtime check): a poll that touched no row leaves no audit row, so an idle
 * worker writes none.
 */
export async function withSystemTxIfAny<T>(
  db: Database,
  request: PollingTxRequest,
  fn: (tx: Tx) => Promise<T>,
  count: (result: T) => number,
  role: SystemTxRole = 'autopilot_worker',
): Promise<T> {
  if (!(POLLING_SCOPES as readonly string[]).includes(request.scope))
    throw new TenantScopeError(`scope ${request.scope} is not a polling scope; use withSystemTx`);
  return runSystemTx(db, request, fn, count, role);
}

async function runSystemTx<T>(
  db: Database,
  request: SystemTxRequest,
  fn: (tx: Tx) => Promise<T>,
  count: ((result: T) => number) | null,
  role: SystemTxRole,
): Promise<T> {
  if (!(SYSTEM_TX_ROLES as readonly string[]).includes(role))
    throw new TenantScopeError(`${role} is not a system transaction role`);
  const userId = validateSystemRequest(request, role);
  assertNotNested();
  const { scope } = request;
  const audit = (tx: Tx, reason: string) =>
    tx.insert(auditEvents).values({
      userId,
      actor: `system:${scope}`,
      action: 'system_scope.use',
      targetType: 'system_scope',
      targetId: scope,
      reason,
      traceId: request.trace.traceId,
    });
  return committed(() =>
    storage.run({ kind: 'system', scope, userId }, () =>
      db.transaction(async (tx) => {
        // One round trip (T-715); a subjectless scope sets no user id.
        await tx.execute(
          userId === null
            ? sql`SELECT set_config('role', ${role}, true), set_config('app.system_scope', ${scope}, true)`
            : sql`SELECT set_config('role', ${role}, true), set_config('app.system_scope', ${scope}, true), set_config('app.user_id', ${userId}, true)`,
        );
        if (count === null) {
          await audit(tx, request.reason);
          return fn(tx);
        }
        const result = await fn(tx);
        const n = count(result);
        if (n > 0) await audit(tx, `${request.reason} (${String(n)} rows)`);
        return result;
      }),
    ),
  );
}

/**
 * Read-only, user-less transaction for global tables (T-510 CO-8 floors and switches). Runs as
 * `autopilot_app` unless the data facade was built with a worker `userRole`: a worker login cannot
 * become `autopilot_app` (T-702), so it reads the same global tables as `autopilot_worker`.
 */
export async function withGlobalReadTx<T>(
  db: Database,
  fn: (tx: Tx) => Promise<T>,
  role: UserTxRole = 'autopilot_app',
): Promise<T> {
  if (!(USER_TX_ROLES as readonly string[]).includes(role))
    throw new TenantScopeError(`${role} is not a user transaction role`);
  assertNotNested();
  return committed(() =>
    storage.run({ kind: 'global_read' }, () =>
      db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('role', ${role}, true)`);
        await tx.execute(sql`SET TRANSACTION READ ONLY`);
        return fn(tx);
      }),
    ),
  );
}

export interface OpsTxRequest {
  readonly reason: string;
  readonly trace: TraceOrigin;
}

/**
 * Operator transaction (T-510 CO-8): role `autopilot_ops`, scope `ops_switch`. Writes go only
 * through `app_set_global_flag`, which audits each change with the operator's staff id.
 */
export async function withOpsTx<T>(
  db: Database,
  request: OpsTxRequest,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  if (request.reason.trim() === '') throw new TenantScopeError('an ops transaction needs a reason');
  assertNotNested();
  return committed(() =>
    storage.run({ kind: 'ops' }, () =>
      db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE autopilot_ops`);
        await tx.execute(sql`SELECT set_config('app.system_scope', 'ops_switch', true)`);
        return fn(tx);
      }),
    ),
  );
}

/**
 * Verifier transaction (T-966 D7): role `autopilot_verifier`. The role reads every domain claim
 * and writes only the outcome columns, reads `companies` and `company_boards` by column, and
 * inserts `verification.*` audit rows with no employer user. Nothing else is granted.
 */
export async function withVerifierTx<T>(db: Database, fn: (tx: Tx) => Promise<T>): Promise<T> {
  assertNotNested();
  return committed(() =>
    storage.run({ kind: 'verifier' }, () =>
      db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE autopilot_verifier`);
        return fn(tx);
      }),
    ),
  );
}

/**
 * Listing transaction (T-968 D11): role `autopilot_listing`. The role reads checking and listed jobs
 * and their live form versions by column, and holds no write grant: every write is a definer that
 * takes the job, revision and version that were checked.
 */
export async function withListingTx<T>(db: Database, fn: (tx: Tx) => Promise<T>): Promise<T> {
  assertNotNested();
  return committed(() =>
    storage.run({ kind: 'listing' }, () =>
      db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE autopilot_listing`);
        return fn(tx);
      }),
    ),
  );
}

/**
 * Runs `fn` as `autopilot_guest` for one visitor without an account (T-863 D3). The API's login may
 * become this role and does not inherit it. The id comes from the key store record, never from the
 * request.
 */
export async function withGuestTx<T>(
  db: Database,
  guestId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  assertUuid(guestId, 'guestId');
  assertNotNested();
  return committed(() =>
    storage.run({ kind: 'guest' }, () =>
      db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('role', 'autopilot_guest', true), set_config('app.guest_id', ${guestId}, true)`,
        );
        return fn(tx);
      }),
    ),
  );
}

/**
 * What a visitor said becomes a user's, in one transaction (T-869 D4). `take` runs as `autopilot_guest` and
 * removes the visitor's row; `write` runs as `autopilot_app` for the user and gets what `take` returned.
 * The visitor's setting is emptied in between, so neither half can touch the other's rows. When `take`
 * returns null there is nothing to claim and `write` does not run. Any error puts the visitor's row back.
 */
export async function withClaimTx<S, T>(
  db: Database,
  ids: { readonly guestId: string; readonly userId: string },
  take: (tx: Tx) => Promise<S | null>,
  write: (tx: Tx, taken: S) => Promise<T>,
): Promise<T | null> {
  assertUuid(ids.guestId, 'guestId');
  assertUuid(ids.userId, 'userId');
  assertNotNested();
  return committed(() =>
    db.transaction(async (tx) => {
      const taken = await storage.run({ kind: 'guest' }, async () => {
        await tx.execute(
          sql`SELECT set_config('role', 'autopilot_guest', true), set_config('app.guest_id', ${ids.guestId}, true)`,
        );
        return take(tx);
      });
      if (taken === null) return null;
      const { userId } = ids;
      return storage.run({ kind: 'user', userId }, async () => {
        await tx.execute(
          sql`SELECT set_config('role', 'autopilot_app', true), set_config('app.guest_id', '', true), set_config('app.user_id', ${userId}, true)`,
        );
        return userTx.run({ userId, tx }, () => write(tx, taken));
      });
    }),
  );
}

/**
 * Runs `fn` as `autopilot_start_count` (T-865 D7): a read-only transaction that may read `start_roles`
 * and nothing else, and that the database cancels after two seconds. The API's login may become this
 * role and does not inherit it. The query that runs here is given titles, place ids and a pay figure,
 * and never a guest id or anything the visitor said.
 */
export async function withStartCountTx<T>(db: Database, fn: (tx: Tx) => Promise<T>): Promise<T> {
  assertNotNested();
  return committed(() =>
    storage.run({ kind: 'start_count' }, () =>
      db.transaction(async (tx) => {
        await tx.execute(sql`SET TRANSACTION READ ONLY`);
        await tx.execute(sql`SELECT set_config('role', 'autopilot_start_count', true)`);
        await tx.execute(sql`SELECT set_config('statement_timeout', '2000', true)`);
        return fn(tx);
      }),
    ),
  );
}

/** The caller is not a live member of the organisation it named (T-965): the API answers 404. */
export class NotOrgMemberError extends TenantScopeError {
  constructor() {
    super('not a member of this organisation');
    this.name = 'NotOrgMemberError';
  }
}

export interface EmployerScope {
  readonly employerUserId: string;
  /** The organisation the request acts in; omitted for routes with none yet (sign-in, create, accept). */
  readonly orgId?: string;
}

/**
 * Employer transaction (T-965 D5): role `autopilot_employer`, `app.employer_user_id` set. With an
 * `orgId`, the membership is checked first through `employer_membership_role`, a definer that takes
 * the user from the setting, and `app.employer_org_id` is set only when it answers. The policies
 * check the membership again on every row (app_current_employer_org), so the setting alone opens
 * nothing. `fn` receives the caller's role in the organisation, or null without one.
 */
export async function withEmployerTx<T>(
  db: Database,
  scope: EmployerScope,
  fn: (tx: Tx, role: OrgRole | null) => Promise<T>,
): Promise<T> {
  assertUuid(scope.employerUserId, 'employerUserId');
  if (scope.orgId !== undefined) assertUuid(scope.orgId, 'orgId');
  assertNotNested();
  const orgId = scope.orgId ?? null;
  return committed(() =>
    storage.run({ kind: 'employer', employerUserId: scope.employerUserId, orgId }, () =>
      db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('role', 'autopilot_employer', true), set_config('app.employer_user_id', ${scope.employerUserId}, true)`,
        );
        if (orgId === null) return fn(tx, null);
        const res = await tx.execute<{ role: string | null }>(
          sql`SELECT employer_membership_role(${orgId}::uuid) AS role`,
        );
        const role = res.rows[0]?.role ?? null;
        if (role === null || !(ORG_ROLES as readonly string[]).includes(role))
          throw new NotOrgMemberError();
        await tx.execute(sql`SELECT set_config('app.employer_org_id', ${orgId}, true)`);
        return fn(tx, role as OrgRole);
      }),
    ),
  );
}

export interface EmployerSignInInput {
  /** The employer WorkOS client's user id (D3); never a candidate provider's. */
  readonly providerSub: string;
  /** The provider's verified email. The caller refuses an unverified one before calling. */
  readonly email: string;
  readonly displayName: string | null;
  readonly traceId: string;
}

/**
 * Signs an employer in (T-965 part 2b): creates or refreshes their employer_users row through the
 * employer_sign_in definer, as autopilot_employer with no employer setting yet, and audits it.
 * The id, or null for a disabled account. Its own transaction, never inside another one.
 */
export async function employerSignIn(
  db: Database,
  input: EmployerSignInInput,
): Promise<string | null> {
  assertNotNested();
  return committed(() =>
    db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('role', 'autopilot_employer', true)`);
      const res = await tx.execute<{ id: string | null }>(
        sql`SELECT employer_sign_in(${input.providerSub}, ${input.email}, ${input.displayName}, ${input.traceId}) AS id`,
      );
      return res.rows[0]?.id ?? null;
    }),
  );
}
