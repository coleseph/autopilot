/**
 * T-956 part 4 at the draft step, against real Postgres 16: a drafted application is placed by the
 * lane policy v2. It is routed to Auto, one click or by hand, asked about once, skipped, or held
 * until the next day, in the T-955 D10 lock order.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import type { FormSchema } from '@autopilot/ats-core';
import { SEND_APPROVAL_VERSION, type SendScope } from '@autopilot/contracts';
import {
  applyTransition,
  raiseFieldNeedsYou,
  recordFormSchema,
  resolveNeedsYouItem,
  saveApplicationAnswer,
  writeGrant,
  type DataAccessHandle,
} from '@autopilot/db';
import {
  confirmTermsForTest,
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { placeDrafted, type PlaceDeps } from './place.js';

const A = randomUUID();
const trace = testTraceOrigin();
const field = (key: string, label: string, knownIntent?: string): FormSchema['fields'][number] => ({
  key,
  signature: `gh:${key}`,
  label,
  family: 'text',
  answerType: key === 'email' ? 'email' : 'text',
  options: [],
  required: true,
  section: key === 'email' ? 'standard' : 'custom',
  sensitivity: 'S1',
  ...(knownIntent === undefined ? {} : { knownIntent }),
});
const SCHEMA: FormSchema = {
  version: 1,
  ats: 'greenhouse',
  source: 'api',
  fields: [field('email', 'Email', 'email')],
};

describe.skipIf(DATABASE_URL === undefined)('T-956 placing a drafted application', () => {
  let tdb: TestDatabase;
  let data: DataAccessHandle;
  /** The person's own requests (their approval, their answers) run as the app role. */
  let web: DataAccessHandle;
  let company = '';
  let baseJob = '';
  let profileId = '';
  let routeOpen = true;

  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;
  const one = async <T extends object>(sql: string, args: unknown[] = []): Promise<T> => {
    const row = (await q<T>(sql, args))[0];
    if (row === undefined) throw new Error('no row');
    return row;
  };
  const deps = (): PlaceDeps => ({ data, routeOpen: () => Promise.resolve(routeOpen) });
  const place = (applicationId: string) =>
    placeDrafted(deps(), { userId: A, applicationId, trace });

  /** An application walked to `drafted`, with its draft and the answer to the form's one field. */
  const drafted = async (
    over: { reserver?: 'user' | 'placer'; lane?: string; profile?: string } = {},
  ) => {
    const { id: jobId } = await one<{ id: string }>(
      `INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags, form_schema_id)
       SELECT title, company_id, board_id, $1, canonical_url, terms_flags, form_schema_id
         FROM jobs WHERE id = $2 RETURNING id`,
      [`ext-${randomUUID()}`, baseJob],
    );
    const profile = over.profile ?? profileId;
    const match = await one<{ id: string }>(
      "INSERT INTO matches (user_id, profile_id, job_id, score, lane, policy_version, status) VALUES ($1, $2, $3, 90, 'one_tap', 'lane-v1', 'new') RETURNING id",
      [A, profile, jobId],
    );
    const { id } = await one<{ id: string }>(
      "INSERT INTO applications (user_id, state, lane, ats, job_id, profile_id, match_id) VALUES ($1, 'matched', $5, 'greenhouse', $2, $3, $4) RETURNING id",
      [A, jobId, profile, match.id, over.lane ?? 'one_tap'],
    );
    await data.withUserTx(A, async (tx) => {
      const placer = over.reserver === 'placer';
      await applyTransition(tx, {
        applicationId: id,
        event: 'queue',
        actor: placer ? 'worker:placer' : `user:${A}`,
        reason: placer ? 'lane_policy' : 'user_action',
        trace,
      });
      for (const event of ['start_draft', 'draft_ready'] as const)
        await applyTransition(tx, { applicationId: id, event, actor: 'system', trace });
      await saveApplicationAnswer(tx, {
        trace,
        userId: A,
        applicationId: id,
        fieldSignature: 'gh:email',
        intentKey: 'email',
        decision: 'stored',
        status: 'ready',
        answerRef: 'account:email',
        value: null,
        factIds: [],
        validatorReport: { source: 'account' },
        promptVersion: null,
      });
    });
    const fact = await one<{ id: string }>(
      "INSERT INTO experience_facts (user_id, text) VALUES ($1, 'Built things') RETURNING id",
      [A],
    );
    await q(
      "INSERT INTO application_drafts (user_id, application_id, resume, cited_fact_ids) VALUES ($1, $2, '{}'::jsonb, ARRAY[$3]::uuid[])",
      [A, id, fact.id],
    );
    return { id, jobId };
  };
  const grant = (over: Partial<SendScope> = {}) =>
    web.withUserTx(A, (tx) =>
      writeGrant(tx, A, {
        approvalId: randomUUID(),
        textVersion: SEND_APPROVAL_VERSION,
        scope: {
          profileIds: [profileId],
          dailyLimit: 20,
          minFit: 50,
          excludedCompanyIds: [],
          answerGroups: ['contact'],
          ...over,
        },
        client: 'web',
        at: new Date(),
      }),
    );
  const head = (id: string) =>
    one<{ state: string; lane: string; waiting: boolean; reasons: string[] | null }>(
      'SELECT state, lane, coalesce(send_after > now(), false) AS waiting, placement_reasons AS reasons FROM applications WHERE id = $1',
      [id],
    );
  const lastEvent = (id: string) =>
    one<{ event: string; reason: string | null; actor: string }>(
      'SELECT event, reason, actor FROM application_events WHERE application_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1',
      [id],
    );
  const queued = async (id: string) =>
    (
      await q<{ topic: string; later: boolean }>(
        "SELECT topic, coalesce(available_at > now(), false) AS later FROM outbox WHERE payload->>'applicationId' = $1 AND topic IN ('workflow.submit', 'workflow.prepare_answers', 'notify.needs_you') ORDER BY created_at, topic",
        [id],
      )
    ).map((r) => (r.later ? `${r.topic} (later)` : r.topic));
  const ask = (applicationId: string) =>
    data.withUserTx(A, (tx) =>
      raiseFieldNeedsYou(tx, {
        userId: A,
        applicationId,
        fieldSignature: 'gh:why',
        intentKey: null,
        reason: 'unknown_question',
        questionText: 'Why this company?',
        normalizedQuestion: 'why this company',
        options: [],
        suggestedAnswer: null,
        suggestedFactIds: [],
      }),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker');
    web = await loginDataAccess(tdb, 'app');
    await confirmTermsForTest(tdb, 'greenhouse');
    await q("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_a', 'a@x.test')", [A]);
    // T-998: an automatic send waits until the person has said who they work for now.
    await q("INSERT INTO employer_answers (user_id, kind) VALUES ($1, 'none')", [A]);
    await q(
      "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ('email', 1, 'email', 'safe', 'S2', 'email')",
    );
    company = (
      await one<{ id: string }>(
        "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
      )
    ).id;
    const board = await one<{ id: string }>(
      "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, 'greenhouse', 'acme', 'import') RETURNING id",
      [company],
    );
    baseJob = (
      await one<{ id: string }>(
        "INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags) VALUES ('Engineer', $1, $2, '123', 'https://boards.greenhouse.io/acme/jobs/123', $3::jsonb) RETURNING id",
        [company, board.id, JSON.stringify(TEST_TERMS_FLAGS)],
      )
    ).id;
    await data.withSystemTx(
      { scope: 'application_runner', userId: A, reason: 'test', trace },
      (tx) =>
        recordFormSchema(tx, {
          jobId: baseJob,
          ats: 'greenhouse',
          signature: 'form:test',
          source: 'api',
          schema: SCHEMA,
        }),
    );
    profileId = (
      await one<{ id: string }>(
        "INSERT INTO profiles (user_id, name, is_default, autonomy, daily_cap, weekly_cap, fit_threshold) VALUES ($1, 'main', true, 'auto', 20, 100, 50) RETURNING id",
        [A],
      )
    ).id;
  });

  afterAll(async () => {
    await data.close();
    await web.close();
    await tdb.drop();
  });

  // Runs first: the person has given no approval yet.
  it('T-956 AC 1: without the person’s approval the application goes to their review, with one audit line', async () => {
    const app = await drafted({ lane: 'auto' });
    expect(await place(app.id)).toEqual({
      kind: 'routed',
      lane: 'one_tap',
      state: 'awaiting_review',
    });
    expect(await head(app.id)).toMatchObject({ lane: 'one_tap', reasons: ['review_chosen'] });
    expect(await lastEvent(app.id)).toMatchObject({
      event: 'route_to_lane',
      actor: 'worker:draft',
    });
    expect(
      await q(
        "SELECT actor, reason FROM audit_events WHERE target_id = $1 AND action = 'application.lane_placed'",
        [app.id],
      ),
    ).toEqual([{ actor: 'system:draft', reason: 'auto_to_one_tap' }]);
    // The answers were prepared before the placement: routing starts no second preparation.
    expect(await queued(app.id)).toEqual([]);
  });

  it('T-956 AC 1: a covered application with nothing to ask goes to Auto, whatever lane the match gave it', async () => {
    await grant();
    const app = await drafted({ lane: 'one_tap' });
    expect(await place(app.id)).toEqual({ kind: 'routed', lane: 'auto', state: 'auto_ready' });
    expect(await head(app.id)).toMatchObject({ state: 'auto_ready', lane: 'auto', reasons: [] });
    expect(await queued(app.id)).toEqual(['workflow.submit']);
    // Placing again changes nothing: the application is not drafted any more.
    expect(await place(app.id)).toEqual({ kind: 'moved' });
    expect(await queued(app.id)).toEqual(['workflow.submit']);
  });

  it('a closed send route is one click, and a profile set to apply by hand is done by hand', async () => {
    routeOpen = false;
    const closed = await drafted();
    expect(await place(closed.id)).toMatchObject({ lane: 'one_tap', state: 'awaiting_review' });
    expect((await head(closed.id)).reasons).toEqual(['system_not_open']);
    routeOpen = true;
    await q("UPDATE profiles SET autonomy = 'manual' WHERE id = $1", [profileId]);
    const byHand = await drafted();
    const placed = await place(byHand.id);
    await q("UPDATE profiles SET autonomy = 'auto' WHERE id = $1", [profileId]);
    expect(placed).toEqual({ kind: 'routed', lane: 'manual', state: 'manual_prep' });
  });

  it('T-704: a first cover letter nobody approved still goes to review', async () => {
    const app = await drafted();
    await q(
      `UPDATE application_drafts SET cover_letter = '{"paragraphs":[]}'::jsonb WHERE application_id = $1`,
      [app.id],
    );
    expect(await place(app.id)).toEqual({
      kind: 'routed',
      lane: 'one_tap',
      state: 'awaiting_review',
    });
  });

  it('T-956 AC 4: a question only the person can answer is asked once; their answer places the application again', async () => {
    const app = await drafted();
    const itemId = await ask(app.id);
    expect(await place(app.id)).toEqual({ kind: 'asked' });
    expect(await head(app.id)).toMatchObject({ state: 'needs_you' });
    expect(await lastEvent(app.id)).toEqual({
      event: 'raise_needs_you',
      reason: 'answers_needed',
      actor: 'worker:draft',
    });
    expect(await queued(app.id)).toEqual(['notify.needs_you']);
    await web.withUserTx(A, (tx) =>
      resolveNeedsYouItem(tx, {
        itemId,
        actor: `user:${A}`,
        trace,
        resolution: { action: 'answer', text: 'I like the product.', save: false },
      }),
    );
    // Back to drafted, and the preparation that places it again is queued (no dead end).
    expect(await head(app.id)).toMatchObject({ state: 'drafted' });
    expect(await queued(app.id)).toEqual(['notify.needs_you', 'workflow.prepare_answers']);
    // The question is not open any more, so it is not asked again. An answer in the person's own
    // words to a question we could not classify is outside what they approved: one click.
    expect(await place(app.id)).toEqual({
      kind: 'routed',
      lane: 'one_tap',
      state: 'awaiting_review',
    });
    expect(
      await q(
        "SELECT 1 FROM application_events WHERE application_id = $1 AND event = 'raise_needs_you'",
        [app.id],
      ),
    ).toHaveLength(1);
  });

  it('T-956 AC 2: a closed job is skipped with its reason; a weak fit skips only what the placer reserved', async () => {
    const closed = await drafted();
    await q('UPDATE jobs SET closed_at = now() WHERE id = $1', [closed.jobId]);
    expect(await place(closed.id)).toEqual({ kind: 'skipped', reason: 'job_closed' });
    expect(await lastEvent(closed.id)).toEqual({
      event: 'skip',
      reason: 'job_closed',
      actor: 'worker:draft',
    });
    const weak = await drafted({ reserver: 'placer' });
    const own = await drafted({ reserver: 'user' });
    await q(
      'UPDATE matches SET score = 40 WHERE id IN (SELECT match_id FROM applications WHERE id = ANY($1::uuid[]))',
      [[weak.id, own.id]],
    );
    expect(await place(weak.id)).toEqual({ kind: 'skipped', reason: 'weak_match' });
    expect(await place(own.id)).toMatchObject({ kind: 'routed', lane: 'one_tap' });
  });

  it('T-956 AC 3: at today’s limit the drafted application waits, and is prepared and placed again the next day', async () => {
    // One send of this profile goes out today, and the profile allows one a day.
    const sent = await drafted();
    expect(await place(sent.id)).toMatchObject({ kind: 'routed', lane: 'auto' });
    await data.withUserTx(A, (tx) =>
      applyTransition(tx, {
        applicationId: sent.id,
        event: 'start_submit',
        actor: 'worker:auto_runner',
        reason: 'lane_policy',
        trace,
      }),
    );
    await q('UPDATE profiles SET daily_cap = 1 WHERE id = $1', [profileId]);
    const app = await drafted({ reserver: 'placer' });
    const outcome = await place(app.id);
    await q('UPDATE profiles SET daily_cap = 20 WHERE id = $1', [profileId]);
    expect(outcome).toEqual({ kind: 'waiting' });
    expect(await head(app.id)).toMatchObject({ state: 'drafted', waiting: true });
    expect(await lastEvent(app.id)).toEqual({
      event: 'defer_send',
      reason: 'daily_limit',
      actor: 'worker:draft',
    });
    expect(await queued(app.id)).toEqual(['workflow.prepare_answers (later)']);
  });

  it('T-955 D10: placing takes the approval row before the application row', async () => {
    const app = await drafted();
    const holder = await tdb.pool.connect();
    const probe = await tdb.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM send_approvals WHERE user_id = $1 FOR UPDATE', [A]);
      const pending = place(app.id);
      await expect
        .poll(
          async () =>
            (
              await probe.query(
                "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE '%send_approvals%' AND pid <> pg_backend_pid()",
              )
            ).rowCount,
          { timeout: 10_000 },
        )
        .toBeGreaterThan(0);
      await probe.query('BEGIN');
      await probe.query('SELECT 1 FROM applications WHERE id = $1 FOR UPDATE NOWAIT', [app.id]);
      await probe.query('ROLLBACK');
      await holder.query('COMMIT');
      expect(await pending).toMatchObject({ kind: 'routed', lane: 'auto' });
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
      probe.release();
    }
  });
});
