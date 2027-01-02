/**
 * T-957: seeds for tests of the browser route. The one test helper outside the pilot worlds that
 * sets a route's audience in a throwaway database (`send-routes.test.ts` refuses any other).
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';

export async function setRouteAudience(
  pool: pg.Pool,
  route: 'runner' | 'extension',
  audience: 'everyone' | 'nobody',
  passiveChecks = false,
  ats: 'greenhouse' | 'lever' | 'ashby' = 'greenhouse',
): Promise<void> {
  await pool.query(
    'UPDATE send_routes SET audience = $2, passive_checks = $3, changed_at = now() WHERE ats = $4 AND route = $1',
    [route, audience, passiveChecks, ats],
  );
}

/** A live pairing of the extension for this person. */
export async function pairBrowser(pool: pg.Pool, userId: string): Promise<void> {
  await pool.query(
    `INSERT INTO extension_pairings (user_id, token_hash, pairing_id, audience, expires_at)
     VALUES ($1, $2, gen_random_uuid(), 'extension', now() + interval '1 day')`,
    [userId, `${randomUUID()}${randomUUID()}`.replaceAll('-', '')],
  );
}

/** An attempt the paired browser holds on this application. Returns its id. */
export async function browserAttempt(
  pool: pg.Pool,
  userId: string,
  applicationId: string,
  state: 'bundle_served' | 'permit_issued' = 'bundle_served',
): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO auto_attempts (id, user_id, application_id, token_hash, target_host, state, expires_at, channel, pairing_id)
     VALUES ($1, $2, $3, $4, 'boards.greenhouse.io', $5, now() + interval '15 minutes', 'extension', gen_random_uuid())`,
    [id, userId, applicationId, `${id}${id}`.replaceAll('-', ''), state],
  );
  return id;
}

const id = async (pool: pg.Pool, sql: string, args: unknown[]): Promise<string> => {
  const row = (await pool.query<{ id: string }>(sql, args)).rows[0];
  if (row === undefined) throw new Error('the seed returned no row');
  return row.id;
};

/** One company with one posting on Greenhouse, and the person's automatic profile. */
export async function seedSendablePosting(
  pool: pg.Pool,
  input: { readonly userId: string; readonly jobUrl: string; readonly termsFlags: unknown },
): Promise<{ readonly jobId: string; readonly profileId: string }> {
  await pool.query(
    "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ('email', 1, 'email', 'safe', 'S2', 'email')",
  );
  const company = await id(
    pool,
    "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
    [],
  );
  const board = await id(
    pool,
    "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, 'greenhouse', 'acme', 'import') RETURNING id",
    [company],
  );
  const jobId = await id(
    pool,
    "INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags) VALUES ('Engineer', $1, $2, '123', $3, $4::jsonb) RETURNING id",
    [company, board, input.jobUrl, JSON.stringify(input.termsFlags)],
  );
  const profileId = await id(
    pool,
    "INSERT INTO profiles (user_id, name, is_default, autonomy, daily_cap, weekly_cap, fit_threshold) VALUES ($1, 'main', true, 'auto', 20, 100, 50) RETURNING id",
    [input.userId],
  );
  return { jobId, profileId };
}

/** A matched application of its own job, a copy of `jobId`, in `queued`, with a draft. */
export async function seedQueuedAuto(
  pool: pg.Pool,
  input: { readonly userId: string; readonly jobId: string; readonly profileId: string },
): Promise<string> {
  const { userId, profileId } = input;
  const job = await id(
    pool,
    `INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags, form_schema_id)
     SELECT title, company_id, board_id, $1, canonical_url, terms_flags, form_schema_id FROM jobs WHERE id = $2 RETURNING id`,
    [`ext-${randomUUID()}`, input.jobId],
  );
  const match = await id(
    pool,
    "INSERT INTO matches (user_id, profile_id, job_id, score, lane, policy_version, status) VALUES ($1, $2, $3, 90, 'auto', 'lane-v2', 'new') RETURNING id",
    [userId, profileId, job],
  );
  const applicationId = await id(
    pool,
    "INSERT INTO applications (user_id, state, lane, ats, job_id, profile_id, match_id) VALUES ($1, 'queued', 'auto', 'greenhouse', $2, $3, $4) RETURNING id",
    [userId, job, profileId, match],
  );
  const fact = await id(
    pool,
    "INSERT INTO experience_facts (user_id, text) VALUES ($1, 'Built things') RETURNING id",
    [userId],
  );
  await pool.query(
    "INSERT INTO application_drafts (user_id, application_id, resume, cited_fact_ids) VALUES ($1, $2, '{}'::jsonb, ARRAY[$3]::uuid[])",
    [userId, applicationId, fact],
  );
  return applicationId;
}
