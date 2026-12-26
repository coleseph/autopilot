/**
 * T-965 test world: two employer organisations, A (a1 owner, a2 recruiter) and B (b1 owner), each
 * with a shared stand-in copy, B with a pending invitation and one audit row. Reset before every
 * test. Connected as the deployed employer login shape (`db`, `loginUrl`); `admin` is the superuser
 * for seeding and assertions.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import type { Database } from '../client.js';
import type { Tx } from '../tx.js';
import { createTestDatabase, loginDatabase, type TestDatabase } from './db.js';

export const EMPLOYER_TABLES = [
  'employer_users',
  'employer_orgs',
  'employer_memberships',
  'employer_invitations',
  'employer_audit_events',
] as const;
export const DENIED = '42501';
export const TRACE = 'trace:t965';

export const ids = {
  a1: randomUUID(),
  a2: randomUUID(),
  b1: randomUUID(),
  orgA: randomUUID(),
  orgB: randomUUID(),
  copyA: randomUUID(),
  copyB: randomUUID(),
  invB: randomUUID(),
};
export const hash = (token: Buffer) => createHash('sha256').update(token).digest();

export async function rows<T>(tx: Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(query)).rows as T[];
}

/** The SQLSTATE a statement fails with inside the transaction, or null. Uses a savepoint. */
export async function stateOf(tx: Tx, query: ReturnType<typeof sql>): Promise<string | null> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(query);
    });
    return null;
  } catch (err) {
    const cause = (err as { cause?: { code?: string }; code?: string }).cause ?? err;
    return (cause as { code?: string }).code ?? 'unknown';
  }
}

export interface EmployerWorld {
  tdb: TestDatabase;
  admin: pg.Pool;
  db: Database;
  loginUrl: string;
  /** Audit rows are append-only and survive the reset, so each test reads only rows after this. */
  mark: Date;
}

/** Registers the suite's hooks and returns the world they fill in. */
export function useEmployerWorld(): EmployerWorld {
  const world = {} as EmployerWorld;
  beforeAll(async () => {
    world.tdb = await createTestDatabase();
    world.admin = world.tdb.pool;
    world.db = await loginDatabase(world.tdb, 'employer');
    world.loginUrl = await world.tdb.loginUrl('employer');
  });
  afterAll(async () => {
    await world.tdb.drop();
  });
  beforeEach(async () => {
    const admin = world.admin;
    // A fresh world per test: two organisations, A (a1 owner, a2 recruiter) and B (b1 owner).
    world.mark =
      (await admin.query<{ t: Date }>('SELECT clock_timestamp() AS t')).rows[0]?.t ?? new Date();
    await admin.query(
      `TRUNCATE employer_memberships, employer_invitations, shared_test_copies, employer_orgs, employer_users CASCADE`,
    );
    await admin.query(
      `INSERT INTO employer_users (id, provider_sub, email) VALUES
         ($1, 'sub_a1', 'a1@a.test'), ($2, 'sub_a2', 'a2@a.test'), ($3, 'sub_b1', 'b1@b.test')`,
      [ids.a1, ids.a2, ids.b1],
    );
    await admin.query(
      `INSERT INTO employer_orgs (id, name, created_by) VALUES ($1, 'Org A', $3), ($2, 'Org B', $4)`,
      [ids.orgA, ids.orgB, ids.a1, ids.b1],
    );
    await admin.query(
      `INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES
         ($1, $3, 'owner'), ($1, $4, 'recruiter'), ($2, $5, 'owner')`,
      [ids.orgA, ids.orgB, ids.a1, ids.a2, ids.b1],
    );
    await admin.query(
      `INSERT INTO employer_invitations (id, org_id, email, role, token_hash, expires_at, invited_by)
       VALUES ($1, $2, 'new@b.test', 'viewer', $3, now() + interval '1 day', $4)`,
      [ids.invB, ids.orgB, hash(randomBytes(32)), ids.b1],
    );
    await admin.query(
      `INSERT INTO shared_test_copies (id, org_id, payload) VALUES ($1, $3, '{"copy":"A"}'), ($2, $4, '{"copy":"B"}')`,
      [ids.copyA, ids.copyB, ids.orgA, ids.orgB],
    );
    await admin.query(
      `INSERT INTO employer_audit_events (org_id, employer_user_id, action, trace_id)
       VALUES ($1, $2, 'org.create', 'seed')`,
      [ids.orgB, ids.b1],
    );
  });
  return world;
}
