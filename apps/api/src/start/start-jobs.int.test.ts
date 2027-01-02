/** T-865 part 3b through the API: up to five sample jobs that fit, from different companies, newest first. */
import { randomUUID } from 'node:crypto';
import { DATABASE_URL } from '@autopilot/db/testing';
import { seedJobSearch } from '@autopilot/db/seed-job-search';
import { beforeAll, describe, expect, it } from 'vitest';
import { Browser, startRig, useStartDatabase } from '../../test/start-rig';

const NURSE = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-865 the sample jobs (real Postgres)', () => {
  const w = useStartDatabase();
  const { q } = w;
  let roles: string[] = [];

  beforeAll(async () => {
    await seedJobSearch(w.pool(), { roles: 14, places: 3, companies: 4 });
    await q("INSERT INTO title_families (id, name) VALUES ($1, 'T-865 jobs')", [randomUUID()]);
    const [fam] = await q<{ id: string }>(
      "SELECT id FROM title_families WHERE name = 'T-865 jobs'",
    );
    await q(
      "INSERT INTO title_catalog (id, title, normalized, family_id, source) VALUES ($1, 'Nurse', 'nurse', $2, 't865')",
      [NURSE, fam?.id],
    );
    // One role of each company in turn, so the twelve below always span all four companies with
    // two to spare. Role ids are random: taken in id order, a company was sometimes left out.
    roles = (
      await q<{ role_id: string }>(
        `SELECT role_id::text FROM job_search
          ORDER BY row_number() OVER (PARTITION BY company_id ORDER BY role_id), company_id`,
      )
    ).map((r) => r.role_id);
    // Twelve remote roles of the title, one day apart; the first is hidden, the next needs a clearance.
    for (const [i, id] of roles.slice(0, 12).entries())
      await q(
        `INSERT INTO start_roles (role_id, title_id, level, refuses_sponsor, needs_us_person, needs_clearance,
           mode, remote_us, in_us, first_listed_at, hidden)
         VALUES ($1, $2, 'mid', false, false, $3, 'remote', true, true, now() - $4::int * interval '1 day', $5)`,
        [id, NURSE, i === 1, i, i === 0],
      );
  });

  it('T-865 AC 1: shows five jobs that fit, one for each company, and none the count left out', async () => {
    const { app } = await startRig(w.data, { realSearch: true });
    const b = new Browser(app);
    const res = await b.say('nurse, remote');
    expect(res.status, res.raw).toBe(200);
    expect(res.answer.count).toMatchObject({ is: 'ok', fits: 10, depends: 1 });
    expect(res.answer.jobs.is).toBe('ok');
    if (res.answer.jobs.is !== 'ok') return;
    const jobs = res.answer.jobs.jobs;
    // Four companies: four jobs. The hidden role and the one that depends on a clearance are not among them.
    expect(jobs).toHaveLength(4);
    expect(new Set(jobs.map((j) => j.company)).size).toBe(4);
    expect(jobs.map((j) => j.id)).not.toContain(roles[0]);
    expect(jobs.map((j) => j.id)).not.toContain(roles[1]);
    for (const j of jobs)
      expect(Object.keys(j).sort()).toEqual(['company', 'id', 'pay', 'place', 'postedAt', 'title']);
  });
});
