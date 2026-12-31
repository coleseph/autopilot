/**
 * T-967 part 1 test world (docs/design/T-967.md sections 2 and 3), real Postgres, connected as the deployed employer
 * login shape: who may claim which job (D1, AC 2), what a claim writes (D7), withdrawal (D9, AC 3), the
 * delivery answer (D10, AC 4), the sweep (what ends a claim) and the walls around the tables.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeEach } from 'vitest';
import { loginDatabase, TEST_TERMS_FLAGS } from './db.js';
import { ids, rows, TRACE, useEmployerWorld } from './employer-world.js';
import { pgArray } from '../role-state.js';
import { withEmployerTx, withSystemTx, type Tx } from '../tx.js';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { createHash, randomBytes } from 'node:crypto';

export const TEXT = 'We allow Autopilot to read and show the jobs we pick on our careers board.';
const asUser =
  (w: { db: Parameters<typeof withEmployerTx>[0] }, user: string, org: string) =>
  <T>(fn: (tx: Tx) => Promise<T>) =>
    withEmployerTx(w.db, { employerUserId: user, orgId: org }, fn);

type World = ReturnType<typeof useEmployerWorld>;

const tierOf = async (world: World, id: string) =>
  (
    await world.admin.query<{ source_tier: string | null }>(
      'SELECT source_tier FROM jobs WHERE id = $1',
      [id],
    )
  ).rows[0]?.source_tier;

const runSweep = async (world: World) =>
  withSystemTx(
    await loginDatabase(world.tdb, 'worker'),
    { scope: 'employer_claim_sweep', reason: 'test', trace: testTraceOrigin() },
    async (tx) =>
      (
        await rows<{ r: Record<string, number> }>(
          tx,
          sql`SELECT app_employer_claim_sweep(${TRACE}) AS r`,
        )
      )[0]?.r ?? {},
  );

const insertId = async (world: World, query: string, params: unknown[]) =>
  String((await world.admin.query<{ id: string }>(query, params)).rows[0]?.id);

/** One company with a confirmed board at 7200 s and three jobs; the organisation A has verified acme.test. */
async function seed(world: World, st: { company: string; board: string; jobs: string[] }) {
  const a = world.admin;
  await a.query(`UPDATE employer_orgs SET verification_status = 'verified'`);
  await a.query(
    'TRUNCATE employer_claimed_jobs, employer_permissions, employer_domain_claims CASCADE',
  );
  st.company = await insertId(
    world,
    `INSERT INTO companies (name, normalized_name, domain) VALUES ('Acme Careers', $1, 'careers.acme.test') RETURNING id`,
    [`acme careers ${randomUUID()}`],
  );
  st.board = await insertId(
    world,
    `INSERT INTO company_boards (company_id, ats, slug, confirmed_via, confirm_checked_at, refresh_interval_s)
     VALUES ($1, 'greenhouse', $2, 'import', now(), 7200) RETURNING id`,
    [st.company, `acme-${randomUUID()}`],
  );
  st.jobs = [];
  for (const t of ['One', 'Two', 'Three'])
    st.jobs.push(
      await insertId(
        world,
        `INSERT INTO jobs (title, company_id, board_id, terms_flags) VALUES ($1, $2, $3, $4::jsonb) RETURNING id`,
        [t, st.company, st.board, JSON.stringify(TEST_TERMS_FLAGS)],
      ),
    );
}

export function useClaimsWorld() {
  const world = useEmployerWorld();
  const st = { company: '', board: '', jobs: [] as string[] };
  const owner = () => asUser(world, ids.a1, ids.orgA);
  const domainClaim = (org: string, domain: string) =>
    world.admin.query(
      `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, status, expires_at, verified_at)
       VALUES ($1, $2, 'dns', $3, 'verified', now() + interval '14 days', now())`,
      [org, domain, createHash('sha256').update(randomBytes(16)).digest()],
    );
  const grant = (run = owner()) =>
    run(async (tx) => {
      const q = sql`SELECT employer_grant_permission(${st.company}::uuid, 'v1', ${TEXT}, true, ${TRACE}) AS id`;
      return (await rows<{ id: string }>(tx, q))[0]?.id ?? '';
    });
  const claim = (permission: string, list: string[], run = owner()) =>
    run(async (tx) => {
      const q = sql`SELECT employer_claim_jobs(${permission}::uuid, ${pgArray(list)}::uuid[], ${TRACE}) AS n`;
      return (await rows<{ n: number }>(tx, q))[0]?.n ?? -1;
    });
  beforeEach(async () => {
    await seed(world, st);
    await domainClaim(ids.orgA, 'acme.test');
  });
  return {
    world,
    st,
    owner,
    recruiter: () => asUser(world, ids.a2, ids.orgA),
    ownerB: () => asUser(world, ids.b1, ids.orgB),
    domainClaim,
    grant,
    claim,
    tier: (id: string) => tierOf(world, id),
    sweep: () => runSweep(world),
  };
}
