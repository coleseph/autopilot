/**
 * T-967 (docs/design/T-967.md sections 2 and 3), real Postgres, connected as the deployed employer login shape.
 */
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { DATABASE_URL, loginDatabase } from './__tests__/db.js';
import { DENIED, ids, rows, stateOf, TRACE } from './__tests__/employer-world.js';
import { TEXT, useClaimsWorld } from './__tests__/claims-world.js';
import { withSystemTx } from './tx.js';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';

describe.skipIf(DATABASE_URL === undefined)('T-967 claims and permissions', () => {
  const w = useClaimsWorld();
  const { world, owner, recruiter, ownerB, domainClaim, grant, claim, tier, sweep } = w;
  let company = '';
  let board = '';
  let jobs: string[] = [];
  beforeEach(() => {
    company = w.st.company;
    board = w.st.board;
    jobs = w.st.jobs;
  });
  it('T-967 AC 2: only the owner of a verified domain grants, and only for that domain’s company', async () => {
    expect(await grant()).toMatch(/^[0-9a-f-]{36}$/);
    await expect(grant(recruiter())).rejects.toBeTruthy();
    await expect(grant(ownerB())).rejects.toBeTruthy();
    const stored = await world.admin.query<{ consent_text: string; shows_description: boolean }>(
      'SELECT consent_text, shows_description FROM employer_permissions',
    );
    expect(stored.rows).toEqual([{ consent_text: TEXT, shows_description: true }]);
    await expect(grant()).rejects.toBeTruthy();
  });

  it('T-967 AC 2: a claim needs a confirmed, recently checked board, an open original, and this company’s job', async () => {
    const p = await grant();
    const listed = await owner()((tx) =>
      rows<{ job_id: string }>(
        tx,
        sql`SELECT * FROM employer_claimable_jobs(${p}::uuid, 50, ${TRACE})`,
      ),
    );
    expect(listed.map((r) => r.job_id).sort()).toEqual([...jobs].sort());
    await world.admin.query('UPDATE jobs SET duplicate_of = $1 WHERE id = $2', [jobs[0], jobs[1]]);
    await world.admin.query('UPDATE jobs SET closed_at = now() WHERE id = $1', [jobs[2]]);
    expect(await claim(p, jobs)).toBe(1);
    const other = randomUUID();
    expect(await claim(p, [other])).toBe(0);
    await world.admin.query(
      `UPDATE company_boards SET confirm_checked_at = now() - interval '9 days' WHERE id = $1`,
      [board],
    );
    await world.admin.query('UPDATE jobs SET duplicate_of = NULL, closed_at = NULL');
    expect(await claim(p, [jobs[1] ?? ''])).toBe(0);
    await world.admin.query(
      `UPDATE company_boards SET confirm_checked_at = now(), confirmed_via = NULL WHERE id = $1`,
      [board],
    );
    expect(await claim(p, [jobs[1] ?? ''])).toBe(0);
  });

  it('T-967: a claim writes the tier and lowers the board cadence once; another organisation cannot also hold the job', async () => {
    const p = await grant();
    expect(await claim(p, jobs.slice(0, 2))).toBe(2);
    expect(await tier(jobs[0] ?? '')).toBe('employer_claimed');
    expect(await tier(jobs[2] ?? '')).toBeNull();
    const b = (
      await world.admin.query<{ refresh_interval_s: number }>(
        'SELECT refresh_interval_s FROM company_boards WHERE id = $1',
        [board],
      )
    ).rows[0];
    expect(b?.refresh_interval_s).toBe(3600);
    expect(await claim(p, jobs.slice(0, 2))).toBe(0);
    // A sub-domain organisation also matches this company, but a job holds one active claim.
    await domainClaim(ids.orgB, 'careers.acme.test');
    const pb = await world.admin
      .query<{ id: string }>(
        `INSERT INTO employer_permissions (org_id, company_id, granted_by, text_version, consent_text)
         VALUES ($1, $2, $3, 'v1', $4) RETURNING id`,
        [ids.orgB, company, ids.b1, TEXT],
      )
      .then((r) => r.rows[0]?.id ?? '');
    expect(await claim(pb, [jobs[0] ?? ''], ownerB())).toBe(0);
    expect(await claim(pb, [jobs[2] ?? ''], ownerB())).toBe(1);
  });

  it('T-967 AC 3: withdrawing returns tiers and cadence, keeps the record, and a second withdrawal does nothing', async () => {
    const p = await grant();
    await claim(p, jobs);
    const n = await owner()(
      async (tx) =>
        (
          await rows<{ n: number }>(
            tx,
            sql`SELECT employer_withdraw_permission(${p}::uuid, ${TRACE}) AS n`,
          )
        )[0]?.n,
    );
    expect(n).toBe(3);
    for (const j of jobs) expect(await tier(j)).toBeNull();
    const b = (
      await world.admin.query<{ refresh_interval_s: number }>(
        'SELECT refresh_interval_s FROM company_boards WHERE id = $1',
        [board],
      )
    ).rows[0];
    expect(b?.refresh_interval_s).toBe(7200);
    const perm = (
      await world.admin.query<{ withdrawn_at: Date | null; consent_text: string }>(
        'SELECT withdrawn_at, consent_text FROM employer_permissions',
      )
    ).rows[0];
    expect(perm?.withdrawn_at).not.toBeNull();
    expect(perm?.consent_text).toBe(TEXT);
    const again = await owner()(
      async (tx) =>
        (
          await rows<{ n: number }>(
            tx,
            sql`SELECT employer_withdraw_permission(${p}::uuid, ${TRACE}) AS n`,
          )
        )[0]?.n,
    );
    expect(again).toBe(0);
    await expect(
      recruiter()((tx) =>
        tx.execute(sql`SELECT employer_withdraw_permission(${p}::uuid, ${TRACE})`),
      ),
    ).rejects.toBeTruthy();
  });

  it('T-967 AC 4: a claim with no delivery answer reads unanswered; the answer, then a withdrawal, change it', async () => {
    const state = async (id: string) =>
      (await world.admin.query<{ s: string }>('SELECT app_job_delivery_state($1) AS s', [id]))
        .rows[0]?.s;
    const p = await grant();
    expect(await state(jobs[0] ?? '')).toBe('none');
    await claim(p, jobs.slice(0, 1));
    expect(await state(jobs[0] ?? '')).toBe('unanswered');
    const set = (choice: string, run = recruiter()) =>
      run((tx) => tx.execute(sql`SELECT employer_set_delivery_choice(${choice}, ${TRACE})`));
    await expect(set('fax')).rejects.toBeTruthy();
    await set('email');
    expect(await state(jobs[0] ?? '')).toBe('email');
    await owner()((tx) =>
      tx.execute(sql`SELECT employer_withdraw_permission(${p}::uuid, ${TRACE})`),
    );
    expect(await state(jobs[0] ?? '')).toBe('none');
  });

  it('T-967: the sweep ends a claim for each stale reason with its own code', async () => {
    const p = await grant();
    await claim(p, jobs);
    await world.admin.query(`UPDATE jobs SET duplicate_of = $1 WHERE id = $2`, [jobs[0], jobs[1]]);
    await world.admin.query(`UPDATE jobs SET closed_at = now() WHERE id = $1`, [jobs[2]]);
    expect(await sweep()).toEqual({ job_duplicate: 1, job_closed: 1 });
    await world.admin.query(
      `UPDATE company_boards SET confirm_checked_at = now() - interval '9 days' WHERE id = $1`,
      [board],
    );
    expect(await sweep()).toEqual({ board_unchecked: 1 });
    expect(await tier(jobs[0] ?? '')).toBeNull();
    await world.admin.query(`UPDATE company_boards SET confirm_checked_at = now() WHERE id = $1`, [
      board,
    ]);
    await world.admin.query(`UPDATE jobs SET duplicate_of = NULL, closed_at = NULL`);
    const p2 = p;
    await claim(p2, jobs.slice(0, 1));
    await world.admin.query(`UPDATE employer_domain_claims SET status = 'lapsed'`);
    expect(await sweep()).toEqual({ domain_lapsed: 1 });
    expect(
      (await world.admin.query('SELECT 1 FROM employer_claimed_jobs WHERE released_at IS NULL'))
        .rowCount,
    ).toBe(0);
  });

  it('T-967: the sweep runs only in its scope, and the employer role has no door to jobs or other organisations’ rows', async () => {
    await expect(
      withSystemTx(
        await loginDatabase(world.tdb, 'worker'),
        { scope: 'visibility_stats', reason: 'x', trace: testTraceOrigin() },
        (tx) => tx.execute(sql`SELECT app_employer_claim_sweep(${TRACE})`),
      ),
    ).rejects.toBeTruthy();
    const p = await grant();
    await claim(p, jobs.slice(0, 1));
    await owner()(async (tx) => {
      expect(await stateOf(tx, sql`SELECT 1 FROM jobs LIMIT 1`)).toBe(DENIED);
      expect(await stateOf(tx, sql`SELECT 1 FROM company_boards LIMIT 1`)).toBe(DENIED);
      expect(
        await stateOf(tx, sql`UPDATE employer_claimed_jobs SET delivery_choice = 'email'`),
      ).toBe(DENIED);
      expect(
        await stateOf(
          tx,
          sql`INSERT INTO employer_permissions (org_id, company_id, granted_by, text_version, consent_text) VALUES (${ids.orgA}, ${company}, ${ids.a1}, 'v', 'x')`,
        ),
      ).toBe(DENIED);
    });
    await ownerB()(async (tx) => {
      expect((await rows(tx, sql`SELECT 1 FROM employer_claimed_jobs`)).length).toBe(0);
      expect((await rows(tx, sql`SELECT 1 FROM employer_permissions`)).length).toBe(0);
    });
  });
});
