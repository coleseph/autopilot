/** T-968: seeds and reads of the employer job tests, kept here because raw SQL lives in this package. */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';

/** Four towns with fixed ids for the first three, so a job can name its place. */
export async function seedPlacesForTest(
  pool: pg.Pool,
  ids: { readonly austin: string; readonly fresno: string; readonly brooklyn: string },
): Promise<void> {
  for (const [id, name, region, lat, lon, population] of [
    [ids.austin, 'Austin', 'US-TX', 30.27, -97.74, 950_000],
    [ids.fresno, 'Fresno', 'US-CA', 36.75, -119.77, 540_000],
    [ids.brooklyn, 'Brooklyn', 'US-NY', 40.65, -73.95, 2_300_000],
    [randomUUID(), 'Austell', 'US-GA', 33.81, -84.63, 7_000],
  ] as const)
    await pool.query(
      `INSERT INTO geo_places (id, name, ascii_name, region, country, lat, lon, population)
         VALUES ($1, $2, $2, $3, 'US', $4, $5, $6)`,
      [id, name, region, lat, lon, population],
    );
}

/** A new verified organisation: the audit trail is append-only and the caps count in it. */
export async function seedEmployerOrgForTest(pool: pg.Pool) {
  const people = {
    org: randomUUID(),
    owner: randomUUID(),
    recruiter: randomUUID(),
    viewer: randomUUID(),
  };
  const { org, owner, recruiter, viewer } = people;
  for (const id of [owner, recruiter, viewer])
    await pool.query('INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, $2, $3)', [
      id,
      `s${id}`,
      `${id}@jobs.test`,
    ]);
  await pool.query(
    `INSERT INTO employer_orgs (id, name, created_by, verification_status) VALUES ($1, 'J', $2, 'verified')`,
    [org, owner],
  );
  await pool.query(
    `INSERT INTO employer_memberships (org_id, employer_user_id, role)
       VALUES ($1, $2, 'owner'), ($1, $3, 'recruiter'), ($1, $4, 'viewer')`,
    [org, owner, recruiter, viewer],
  );
  return people;
}

/** The employer audit rows of one subject, oldest first. */
export async function employerAuditsForTest(pool: pg.Pool, subject: string) {
  const { rows } = await pool.query<{ action: string; subject_id: string }>(
    `SELECT action, subject_id FROM employer_audit_events WHERE subject_id LIKE $1 ORDER BY created_at, id`,
    [`${subject}%`],
  );
  return rows;
}
