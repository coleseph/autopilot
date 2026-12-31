/**
 * T-967 (docs/design/T-967.md sections 2 and 3), real Postgres, connected as the deployed employer login shape.
 */
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { DATABASE_URL, TEST_TERMS_FLAGS } from './__tests__/db.js';
import { ids, TRACE } from './__tests__/employer-world.js';
import { TEXT, useClaimsWorld } from './__tests__/claims-world.js';
import { randomUUID } from 'node:crypto';

describe.skipIf(DATABASE_URL === undefined)('T-967 board cadence and the sweep audit', () => {
  const w = useClaimsWorld();
  const { world, owner, ownerB, domainClaim, grant, claim, sweep } = w;
  let company = '';
  let board = '';
  let jobs: string[] = [];
  beforeEach(() => {
    company = w.st.company;
    board = w.st.board;
    jobs = w.st.jobs;
  });
  const interval = async (id: string) =>
    (
      await world.admin.query<{
        refresh_interval_s: number;
        claim_previous_interval_s: number | null;
      }>('SELECT refresh_interval_s, claim_previous_interval_s FROM company_boards WHERE id = $1', [
        id,
      ])
    ).rows[0];
  const secondBoard = async (every: number) => {
    const b = String(
      (
        await world.admin.query<{ id: string }>(
          `INSERT INTO company_boards (company_id, ats, slug, confirmed_via, confirm_checked_at, refresh_interval_s)
           VALUES ($1, 'lever', $2, 'import', now(), $3) RETURNING id`,
          [company, `acme-${randomUUID()}`, every],
        )
      ).rows[0]?.id,
    );
    const j = String(
      (
        await world.admin.query<{ id: string }>(
          `INSERT INTO jobs (title, company_id, board_id, terms_flags) VALUES ('Four', $1, $2, $3::jsonb) RETURNING id`,
          [company, b, JSON.stringify(TEST_TERMS_FLAGS)],
        )
      ).rows[0]?.id,
    );
    return { board: b, job: j };
  };

  it('T-967: jobs on two boards pin both, each is restored to its own interval, and a board another claim still holds stays pinned', async () => {
    const two = await secondBoard(14400);
    const p = await grant();
    await claim(p, [jobs[0] ?? '', two.job]);
    expect(await interval(board)).toEqual({
      refresh_interval_s: 3600,
      claim_previous_interval_s: 7200,
    });
    expect(await interval(two.board)).toEqual({
      refresh_interval_s: 3600,
      claim_previous_interval_s: 14400,
    });
    // A claim by a second organisation on the first board keeps it pinned after the first permission ends.
    await domainClaim(ids.orgB, 'careers.acme.test');
    const pb = await world.admin
      .query<{ id: string }>(
        `INSERT INTO employer_permissions (org_id, company_id, granted_by, text_version, consent_text)
         VALUES ($1, $2, $3, 'v1', $4) RETURNING id`,
        [ids.orgB, company, ids.b1, TEXT],
      )
      .then((r) => r.rows[0]?.id ?? '');
    expect(await claim(pb, [jobs[2] ?? ''], ownerB())).toBe(1);
    await owner()((tx) =>
      tx.execute(sql`SELECT employer_withdraw_permission(${p}::uuid, ${TRACE})`),
    );
    expect(await interval(two.board)).toEqual({
      refresh_interval_s: 14400,
      claim_previous_interval_s: null,
    });
    expect(await interval(board)).toEqual({
      refresh_interval_s: 3600,
      claim_previous_interval_s: 7200,
    });
    await ownerB()((tx) =>
      tx.execute(sql`SELECT employer_withdraw_permission(${pb}::uuid, ${TRACE})`),
    );
    expect(await interval(board)).toEqual({
      refresh_interval_s: 7200,
      claim_previous_interval_s: null,
    });
  });

  it('T-967: a board that sat at 3600 on its own keeps 3600 after withdrawal', async () => {
    const two = await secondBoard(3600);
    const p = await grant();
    await claim(p, [two.job]);
    await owner()((tx) =>
      tx.execute(sql`SELECT employer_withdraw_permission(${p}::uuid, ${TRACE})`),
    );
    expect(await interval(two.board)).toEqual({
      refresh_interval_s: 3600,
      claim_previous_interval_s: null,
    });
    expect(await interval(board)).toEqual({
      refresh_interval_s: 7200,
      claim_previous_interval_s: null,
    });
  });

  it('T-967: the sweep writes one audit row per ended permission and released claim with its reason and trace id, and restores the cadence', async () => {
    const p = await grant();
    await claim(p, jobs.slice(0, 2));
    await world.admin.query(`UPDATE jobs SET closed_at = now() WHERE id = $1`, [jobs[0]]);
    await sweep();
    await world.admin.query(`UPDATE employer_domain_claims SET status = 'lapsed'`);
    await sweep();
    const audit = await world.admin.query<{
      action: string;
      subject_id: string;
      trace_id: string;
      employer_user_id: string | null;
    }>(
      `SELECT action, subject_id, trace_id, employer_user_id FROM employer_audit_events WHERE action LIKE 'system.%' AND subject_id = ANY($1::text[]) ORDER BY created_at, id`,
      [
        [
          `${jobs[0]}:job_closed`,
          `${jobs[0]}:domain_lapsed`,
          `${jobs[1]}:domain_lapsed`,
          `${p}:domain_lapsed`,
        ],
      ],
    );
    expect(audit.rows.map((r) => [r.action, r.subject_id])).toEqual([
      ['system.claim_released', `${jobs[0]}:job_closed`],
      ['system.claim_released', `${jobs[1]}:domain_lapsed`],
      ['system.permission_ended', `${p}:domain_lapsed`],
    ]);
    for (const r of audit.rows) {
      expect(r.trace_id).toBe(TRACE);
      expect(r.employer_user_id).toBeNull();
    }
    expect(await interval(board)).toEqual({
      refresh_interval_s: 7200,
      claim_previous_interval_s: null,
    });
  });
});
