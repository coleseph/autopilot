/**
 * T-968 test world, on top of the T-965 one (employer-world.ts): both organisations verified, a3
 * added as A's viewer, a job in A with a pay range (jobA, a draft written by a1 as the employer
 * login) and a draft job in B without one (jobB). Reset before every test.
 */
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeEach } from 'vitest';
import { withEmployerTx, type Tx } from '../tx.js';
import { ids, rows, TRACE, useEmployerWorld, type EmployerWorld } from './employer-world.js';

export const CHECK_VIOLATION = '23514';
export const a3 = randomUUID();

/** A compiled native form with one question, as part 1's compileNativeForm would give. */
export const form = (label: string) => ({
  ats: 'autopilot',
  source: 'native',
  fields: [{ key: 'lib_work_authorization', label }],
});
export const hashOf = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Calls the publish definer; returns the version id and number. */
export async function publish(tx: Tx, job: string, label: string, certifies = false) {
  const schema = form(label);
  const [row] = await rows<{ version_id: string; n: number }>(
    tx,
    sql`SELECT * FROM employer_publish_job(${job}::uuid, ${JSON.stringify(schema)}::jsonb, ${hashOf(schema)}, NULL, ${certifies}, ${TRACE})`,
  );
  if (row === undefined) throw new Error('publish returned no row');
  return row;
}

export interface JobsWorld extends EmployerWorld {
  jobA: string;
  jobB: string;
  /** Runs fn as a1, owner of A. */
  asA1: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
}

/** Registers the suite's hooks and returns the world they fill in. */
export function useJobsWorld(): JobsWorld {
  const world = useEmployerWorld() as JobsWorld;
  world.asA1 = (fn) => withEmployerTx(world.db, { employerUserId: ids.a1, orgId: ids.orgA }, fn);
  beforeEach(async () => {
    const admin = world.admin;
    await admin.query(`UPDATE employer_orgs SET verification_status = 'verified'`);
    await admin.query(
      `INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, 'sub_a3', 'a3@a.test')`,
      [a3],
    );
    await admin.query(
      `INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES ($1, $2, 'viewer')`,
      [ids.orgA, a3],
    );
    world.jobA = await world.asA1(async (tx) => {
      const [row] = await rows<{ id: string }>(
        tx,
        sql`INSERT INTO employer_jobs (org_id, title, created_by, pay_min, pay_max, pay_currency, pay_period)
            VALUES (${ids.orgA}, 'Backend engineer', ${ids.a1}, 120000, 150000, 'USD', 'year') RETURNING id`,
      );
      return row?.id ?? '';
    });
    const b = await admin.query<{ id: string }>(
      `INSERT INTO employer_jobs (org_id, title, created_by) VALUES ($1, 'B job', $2) RETURNING id`,
      [ids.orgB, ids.b1],
    );
    world.jobB = b.rows[0]?.id ?? '';
  });
  return world;
}
