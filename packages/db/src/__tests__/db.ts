/** Throwaway databases for integration tests (real Postgres 16 + pgvector). */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createDataAccess, type DataAccessHandle } from '../access.js';
import { createDatabase, createPool, type Database, type PoolOptions } from '../client.js';
import { runMigrations } from '../migrate.js';

export const DATABASE_URL = process.env['DATABASE_URL'];

/**
 * The deployed logins (migration 0057): `app` is autopilot_app_login (a member of autopilot_app),
 * `worker` is autopilot_worker_login, `privacy` is autopilot_privacy_login and `gmail` is
 * autopilot_gmail_login (all members of autopilot_worker; CO-18 added the gmail one), `ops` is autopilot_ops_login and `support` is autopilot_support_login. CI's DATABASE_URL is a superuser, which may SET ROLE to anything and bypasses
 * RLS, so a suite that only uses it cannot see a role or policy bug that RDS would hit (T-702).
 */
/** `employer` is autopilot_employer_login (T-965), a member of autopilot_employer only; `verifier` is autopilot_verifier_login (T-966), a member of autopilot_verifier only; `listing` is autopilot_listing_login (T-968), a member of autopilot_listing only. */
export type LoginKind =
  | 'app'
  | 'worker'
  | 'privacy'
  | 'gmail'
  | 'ops'
  | 'support'
  | 'employer'
  | 'verifier'
  | 'listing'
  | 'mail';

const LOGIN_GROUP: Record<
  LoginKind,
  | 'autopilot_app'
  | 'autopilot_worker'
  | 'autopilot_ops'
  | 'autopilot_support'
  | 'autopilot_employer'
  | 'autopilot_verifier'
  | 'autopilot_listing'
  | 'autopilot_mail'
> = {
  app: 'autopilot_app',
  worker: 'autopilot_worker',
  privacy: 'autopilot_worker',
  gmail: 'autopilot_worker',
  ops: 'autopilot_ops',
  support: 'autopilot_support',
  employer: 'autopilot_employer',
  verifier: 'autopilot_verifier',
  listing: 'autopilot_listing',
  mail: 'autopilot_mail',
};

export interface TestDatabase {
  /** The admin connection (superuser): for seeding and assertions, not for the code under test. */
  readonly pool: pg.Pool;
  readonly name: string;
  /**
   * A connection string for a throwaway login with the shape of a deployed one: NOSUPERUSER,
   * NOBYPASSRLS, a member of the same group role only. The role is created on first use, named
   * uniquely for this database, and dropped by `drop()`.
   */
  loginUrl(kind: LoginKind): Promise<string>;
  /** Pools a suite opened as a login; `drop()` ends them before the database goes. */
  adopt(pool: pg.Pool): pg.Pool;
  drop(): Promise<void>;
}

/**
 * The data facade for code that runs under a deployed login: connects as a throwaway login of the
 * given kind, and workers and the privacy fleet run user transactions as autopilot_worker (the
 * composition roots pass the same userRole). Use this instead of `createDataAccess` with the
 * superuser URL.
 */
export async function loginDataAccess(
  tdb: TestDatabase,
  kind: LoginKind,
  options: Omit<PoolOptions, 'connectionString'> = {},
): Promise<DataAccessHandle> {
  if (kind === 'employer' || kind === 'verifier' || kind === 'listing')
    throw new Error(`the ${kind} login has no data facade; use loginDatabase`);
  return createDataAccess({
    ...options,
    connectionString: await tdb.loginUrl(kind),
    ...(kind === 'gmail' || kind === 'mail'
      ? { userRole: `autopilot_${kind}` as const, systemRole: `autopilot_${kind}` as const }
      : LOGIN_GROUP[kind] === 'autopilot_worker'
        ? { userRole: 'autopilot_worker' as const }
        : { systemRole: 'autopilot_api_system' as const }),
  });
}

/**
 * A Drizzle handle on a throwaway login of the given kind, for suites that call `withUserTx(db, …)`
 * or `withSystemTx(db, …)` directly. App logins run user transactions as autopilot_app; worker
 * and privacy logins cannot SET ROLE autopilot_app, so a suite that mixes both opens one of each.
 * Seeding and assertions that need to see every row use `tdb.pool` (the superuser).
 */
export async function loginDatabase(
  tdb: TestDatabase,
  kind: LoginKind,
  options: Omit<PoolOptions, 'connectionString'> = {},
): Promise<Database> {
  const pool = tdb.adopt(
    createPool({ max: 4, ...options, connectionString: await tdb.loginUrl(kind) }),
  );
  return createDatabase(pool);
}

function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.href;
}

export async function createTestDatabase(
  options: { migrate?: boolean } = {},
): Promise<TestDatabase> {
  if (DATABASE_URL === undefined) throw new Error('DATABASE_URL is not set');
  const name = `autopilot_t_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const pool = createPool({ connectionString: withDatabase(DATABASE_URL, name), max: 4 });
  if (options.migrate !== false) await runMigrations(pool);
  const password = `pw_${randomUUID().replaceAll('-', '')}`;
  const logins = new Map<LoginKind, string>();
  const adopted: pg.Pool[] = [];
  const roleFor = (kind: LoginKind) => `t_${kind}_${name.slice(-12)}`;
  return {
    pool,
    name,
    loginUrl: async (kind) => {
      const role = roleFor(kind);
      if (!logins.has(kind)) {
        await pool.query(
          `CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE ${LOGIN_GROUP[kind]} PASSWORD '${password}'`,
        );
        // The deployed app login carries these limits (0057); a suite should trip them as RDS would.
        if (kind === 'app') {
          // The deployed app login's system-scope role (0084): usable with SET ROLE, never inherited.
          await pool.query(`GRANT autopilot_api_system TO ${role} WITH INHERIT FALSE, SET TRUE`);
          // T-863: and for visitors without an account.
          await pool.query(`GRANT autopilot_guest TO ${role} WITH INHERIT FALSE, SET TRUE`);
          // T-865: and for the count of open roles that a visitor may ask for.
          await pool.query(`GRANT autopilot_start_count TO ${role} WITH INHERIT FALSE, SET TRUE`);
          await pool.query(`ALTER ROLE ${role} SET statement_timeout = '30s'`);
          await pool.query(`ALTER ROLE ${role} SET idle_in_transaction_session_timeout = '60s'`);
        }
        // The deployed gmail login joins the Gmail group role too (0089, CO-28), which the Gmail
        // process SET ROLEs to for every transaction.
        if (kind === 'gmail') await pool.query(`GRANT autopilot_gmail TO ${role}`);
        logins.set(kind, role);
      }
      const u = new URL(withDatabase(DATABASE_URL, name));
      u.username = role;
      u.password = password;
      return u.href;
    },
    adopt: (p) => {
      adopted.push(p);
      return p;
    },
    drop: async () => {
      await Promise.all(adopted.map((p) => p.end().catch(() => undefined)));
      await pool.end();
      const c = new pg.Client({ connectionString: DATABASE_URL });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      for (const role of logins.values()) await c.query(`DROP ROLE IF EXISTS ${role}`);
      await c.end();
    },
  };
}

export type Role =
  | 'autopilot_app'
  | 'autopilot_worker'
  | 'autopilot_gmail'
  | 'autopilot_analytics'
  | 'autopilot_support'
  | 'autopilot_breakglass'
  | 'autopilot_listing';

/**
 * Runs fn in a transaction as `role` with app.user_id set, then rolls back.
 * Test-only stand-in for withUserTx (T-102).
 */
export async function asRole<T>(
  pool: pg.Pool,
  role: Role,
  userId: string | null,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL ROLE ${role}`);
    if (userId !== null) await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    return await fn(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

/** Expect a query to fail with a given SQLSTATE. Uses a savepoint so the transaction survives. */
export async function sqlState(
  client: pg.PoolClient,
  text: string,
  values: unknown[] = [],
): Promise<string | null> {
  await client.query('SAVEPOINT probe');
  try {
    await client.query(text, values);
    await client.query('RELEASE SAVEPOINT probe');
    return null;
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT probe');
    return (err as { code?: string }).code ?? 'unknown';
  }
}

/**
 * Test-only: creates an application already in `state` (T-107). New rows may start only in an
 * initial state, so this inserts a queued row and then moves it the way applyTransition does
 * (flag + matching application_events row in one transaction), with event `test_seed`.
 */
/** Test-only snapshot with opaque answers, so an application may enter `submitted` (T-411). */
export async function insertTestSnapshot(
  db: { query: (text: string, values: unknown[]) => Promise<unknown> },
  userId: string,
  applicationId: string,
): Promise<void> {
  await db.query(
    "INSERT INTO application_snapshots (user_id, application_id, enc_answers, answers_digest, submitted_at, attempt) SELECT $1, $2, '\\x00', 'test', now(), 1 + count(*) FROM application_events WHERE application_id = $2 AND event = 'undo_observed_submit' ON CONFLICT DO NOTHING",
    [userId, applicationId],
  );
}

export async function seedApplication(
  pool: pg.Pool,
  row: {
    userId: string;
    state: string;
    profileId?: string;
    lane?: string;
    submittedAt?: Date;
  },
): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: string }>(
      "INSERT INTO applications (user_id, profile_id, lane, ats, state) VALUES ($1, $2, $3, 'greenhouse', 'queued') RETURNING id",
      [row.userId, row.profileId ?? null, row.lane ?? null],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('seedApplication: insert returned no row');
    if (row.state === 'submitted') await insertTestSnapshot(client, row.userId, id);
    if (row.state !== 'queued') {
      await client.query("SELECT set_config('app.state_transition', $1, true)", [id]);
      await client.query('UPDATE applications SET state = $2, submitted_at = $3 WHERE id = $1', [
        id,
        row.state,
        row.submittedAt ?? null,
      ]);
      await client.query(
        "INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor) VALUES ($1, $2, 'queued', $3, 'test_seed', 'system')",
        [row.userId, id, row.state],
      );
    }
    await client.query('COMMIT');
    return id;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** A new person with one application to `jobId`, sent two days ago (T-1014). Superuser pool only. */
export async function seedSentApplication(
  pool: pg.Pool,
  user: { readonly id: string; readonly email: string },
  jobId: string,
): Promise<string> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user.id,
      `wos-${user.id}`,
      user.email,
    ]);
    const { rows } = await c.query<{ id: string }>(
      "INSERT INTO applications (user_id, job_id, ats, state) VALUES ($1, $2, 'ashby', 'queued') RETURNING id",
      [user.id, jobId],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('seedSentApplication: insert returned no row');
    await insertTestSnapshot(c, user.id, id);
    // Test-only history: triggers off for this transaction (superuser).
    await c.query('SET LOCAL session_replication_role = replica');
    await c.query("UPDATE applications SET state = 'submitted' WHERE id = $1", [id]);
    await c.query(
      `INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor, created_at)
       VALUES ($1, $2, 'queued', 'submitted', 'test_seed', 'system', now() - interval '2 days')`,
      [user.id, id],
    );
    await c.query('COMMIT');
    return id;
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    c.release();
  }
}

/** Test-only terms flags for job rows (T-301: every job row must carry them). */
export const TEST_TERMS_FLAGS = {
  v: 1,
  source: 'test_source',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
} as const;

export { confirmTermsForTest } from './terms.js';
export { openFillSwitchForOwnerForTest } from './fill.js';
/** T-832: a throwaway database on a simulated clock. Tests only; never part of the package's own entry. */
export {
  installDatabaseClock,
  onDatabaseClock,
  realClockCalls,
  transactionTimes,
  type RealClockCall,
} from './database-clock.js';
export {
  browserAttempt,
  pairBrowser,
  seedQueuedAuto,
  seedSendablePosting,
  setRouteAudience,
} from './extension-seed.js';
export { clearPostingFlagForTest } from './posting-clear.js';
export {
  employerAuditsForTest,
  seedEmployerOrgForTest,
  seedPlacesForTest,
} from './employer-seed.js';
export {
  lapseEmployerOrgsForTest,
  listingReadsForTest,
  seedListingOrgForTest,
  seedListingPlacesForTest,
  type ListingReads,
} from './listing-seed.js';
export { seedStaffForTest, staffAuditsForTest } from './staff-seed.js';
export { inOrder } from './in-order.js';
export { addRouteHealthRowForTest, setSendRouteAgeForTest } from './send-route-hold.js';
