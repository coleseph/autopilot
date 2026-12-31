/**
 * Seeds for tests outside this package about applications to employers in the app (T-969 part 4): a
 * published job as the listing worker leaves it, and one candidate with a drafted application in review.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { seedApplication, TEST_TERMS_FLAGS } from './application-seed.js';

/** The public copy of a published employer job, with the form its application is made from. */
export async function listEmployerJobForTest(
  pool: pg.Pool,
  job: {
    readonly employerJobId: string;
    readonly title: string;
    readonly schema: unknown;
    readonly formHash: string;
  },
): Promise<string> {
  const id = async (text: string, args: unknown[]) =>
    (await pool.query<{ id: string }>(text, args)).rows[0]?.id ?? '';
  const source = await id(
    `INSERT INTO job_sources (key, name, terms_flags) VALUES ($1, 'Autopilot', $2) RETURNING id`,
    [`autopilot_${randomUUID()}`, TEST_TERMS_FLAGS],
  );
  const form = await id(
    `INSERT INTO form_schemas (ats, signature, schema, source, version)
       VALUES ('autopilot', $1, $2::jsonb, 'native', 1)
       ON CONFLICT (ats, signature, version) DO UPDATE SET source = EXCLUDED.source RETURNING id`,
    [job.formHash, JSON.stringify(job.schema)],
  );
  const listed = await id(
    `INSERT INTO jobs (source_id, external_id, title, terms_flags, first_seen_at, last_seen_at, form_schema_id, content_hash)
       VALUES ($1, $2, $3, $4, now(), now(), $5, $6) RETURNING id`,
    [source, job.employerJobId, job.title, TEST_TERMS_FLAGS, form, randomUUID()],
  );
  await pool.query(`UPDATE employer_jobs SET status = 'listed', job_id = $2 WHERE id = $1`, [
    job.employerJobId,
    listed,
  ]);
  return listed;
}

export interface SeededReview {
  readonly user: string;
  readonly application: string;
}

/** A candidate, and their drafted application to a listed job, waiting for their review. */
export async function seedInAppReviewForTest(pool: pg.Pool, jobId: string): Promise<SeededReview> {
  const user = randomUUID();
  await pool.query(
    `INSERT INTO users (id, workos_user_id, email, legal_name) VALUES ($1, $2, $3, 'Dana Example')`,
    [user, `w_${user}`, `${user}@c.test`],
  );
  const role = await pool.query<{ id: string }>(
    `INSERT INTO experience_items (user_id, title, employer, start_date, is_current)
       VALUES ($1, 'Engineer', 'Initech', '2021-03-01', true) RETURNING id`,
    [user],
  );
  const fact = await pool.query<{ id: string }>(
    `INSERT INTO experience_facts (user_id, experience_item_id, text, user_verified_at)
       VALUES ($1, $2, 'Built the billing service', now()) RETURNING id`,
    [user, role.rows[0]?.id],
  );
  const application = await seedApplication(pool, {
    userId: user,
    state: 'awaiting_review',
    lane: 'one_tap',
  });
  await pool.query(`UPDATE applications SET job_id = $2, ats = 'autopilot' WHERE id = $1`, [
    application,
    jobId,
  ]);
  const cited = fact.rows[0]?.id ?? '';
  const header = {
    title: 'Engineer',
    employer: 'Initech',
    startDate: '2021-03-01',
    endDate: null,
    isCurrent: true,
  };
  const resume = {
    summary: null,
    sections: [
      {
        roleId: role.rows[0]?.id,
        header,
        bullets: [{ text: 'Built the billing service', factIds: [cited] }],
      },
    ],
    skills: [],
  };
  await pool.query(
    `INSERT INTO application_drafts (user_id, application_id, resume, cited_fact_ids)
       VALUES ($1, $2, $3::jsonb, ARRAY[$4]::uuid[])`,
    [user, application, JSON.stringify(resume), cited],
  );
  return { user, application };
}
