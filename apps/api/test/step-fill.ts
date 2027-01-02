/**
 * Test data for the step-fill routes (T-754 part 3). The system rule is made up and reads example
 * addresses only: no page is opened and nothing is sent anywhere.
 */
import type { FillTermsEntry } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { applyTransition, type DataAccess } from '@autopilot/db';
import { TEST_TERMS_FLAGS, type TestDatabase } from '@autopilot/db/testing';
import type { StepTenantResolver } from '../src/step-fill/types';

export const FAKE_STEP_SYSTEM: StepTenantResolver = {
  system: 'workable',
  tenantOf: (url) => {
    if (url.hostname !== 'apply.workable.example') return null;
    const m = /^\/([a-z0-9-]+)\/j\/([A-Z0-9]+)(\/apply|\/done)?\/?$/.exec(url.pathname);
    return m === null ? null : { tenant: m[1] ?? '', job: m[2] ?? null };
  },
};

export const FILL_TEST_ENTRY: FillTermsEntry = {
  system: 'workable',
  verdict: 'fill_allowed',
  termsUrl: 'https://www.workable.com/terms',
  readOn: '2027-01-02',
  readBy: 'cole',
  rereadBy: '2027-06-30',
  needs: 'owner',
};
export const FILL_TEST_SOURCE = {
  register: { version: 'fill-terms-v1', entries: [FILL_TEST_ENTRY] },
  today: '2027-01-10',
  earlySavingDecided: true,
};

const rows = async <T extends object>(tdb: TestDatabase, sql: string, args: unknown[]) =>
  (await tdb.pool.query<T>(sql, args)).rows;

/** Two users, a phone answer and a sealed sensitive answer for the first, and one company on two systems. */
export async function seedStepFill(tdb: TestDatabase, a: string, b: string): Promise<string> {
  await rows(
    tdb,
    `INSERT INTO users (id, workos_user_id, email, legal_name) VALUES
       ($1, 'w_a', 'a@x.test', 'Ada Example'), ($2, 'w_b', 'b@x.test', 'Bo Example')`,
    [a, b],
  );
  for (const [key, sens] of [
    ['phone', 'S2'],
    ['eeo_gender', 'S3'],
  ] as const) {
    const intent = (
      await rows<{ id: string }>(
        tdb,
        "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ($1, 1, $1, 'safe', $2, 'text') RETURNING id",
        [key, sens],
      )
    )[0]?.id;
    // The database refuses a plain S3 answer; this one is opaque bytes nobody here can open.
    if (key === 'phone')
      await rows(
        tdb,
        "INSERT INTO answers (user_id, intent_id, value, source) VALUES ($1, $2, '+1 555 0100', 'user')",
        [a, intent],
      );
    else
      await rows(
        tdb,
        "INSERT INTO answers (user_id, intent_id, enc_value, source) VALUES ($1, $2, $3, 'user')",
        [a, intent, Buffer.from('not a real answer')],
      );
  }
  const company =
    (
      await rows<{ id: string }>(
        tdb,
        "INSERT INTO companies (name, normalized_name) VALUES ('Example Co', 'example co') RETURNING id",
        [],
      )
    )[0]?.id ?? '';
  await rows(
    tdb,
    "INSERT INTO company_boards (company_id, ats, slug) VALUES ($1, 'workable', 'exampleco'), ($1, 'greenhouse', 'exampleco')",
    [company],
  );
  return company;
}

/** A Manual application on the made-up tenant, walked towards manual_prep through the state machine. */
export async function newStepFillApp(
  ctx: { tdb: TestDatabase; data: DataAccess; company: string },
  user: string,
  job: string,
  ats: string,
  upTo: number,
): Promise<string> {
  const jobId =
    (
      await rows<{ id: string }>(
        ctx.tdb,
        `INSERT INTO jobs (title, company_id, board_id, external_id, terms_flags)
         SELECT 'Engineer', $1, b.id, $2, $3::jsonb FROM company_boards b WHERE b.ats = $4
         RETURNING id`,
        [ctx.company, job, JSON.stringify(TEST_TERMS_FLAGS), ats],
      )
    )[0]?.id ?? '';
  const id =
    (
      await rows<{ id: string }>(
        ctx.tdb,
        "INSERT INTO applications (user_id, state, lane, ats, job_id) VALUES ($1, 'queued', 'manual', $2, $3) RETURNING id",
        [user, ats, jobId],
      )
    )[0]?.id ?? '';
  await ctx.data.withUserTx(user, async (tx) => {
    for (const event of (['start_draft', 'draft_ready', 'route_to_lane'] as const).slice(0, upTo)) {
      await applyTransition(tx, {
        applicationId: id,
        event,
        actor: 'system',
        trace: testTraceOrigin(),
      });
    }
  });
  return id;
}
