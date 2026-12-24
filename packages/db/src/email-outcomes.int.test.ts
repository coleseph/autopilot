/**
 * T-728 email outcomes (docs/design/T-728-email-outcomes.md) on real Postgres 16: which
 * applications an employer email may move, and the user's undo of such a move.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { EMAIL_OUTCOME_ACTOR, InvalidTransitionError } from '@autopilot/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyTransition } from './applications.js';
import { listOutcomeCandidates, recordEmailOutcome } from './email-outcomes.js';
import type { DataAccessHandle } from './access.js';
import {
  createTestDatabase,
  DATABASE_URL,
  insertTestSnapshot,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-728 email outcomes', () => {
  let tdb: TestDatabase;
  /** The Gmail worker's login (the linker) and the API's login (the user's undo). */
  let worker: DataAccessHandle;
  let api: DataAccessHandle;
  const user = randomUUID();
  const other = randomUUID();
  const trace = testTraceOrigin('e'.repeat(32));
  const jobs: Record<string, string> = {};

  const one = async (text: string, values: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id as string;

  /** An application on `company`'s job, moved to `state` as if `daysAgo` days ago (test only). */
  async function seed(
    owner: string,
    company: string,
    state: string,
    opts: { daysAgo?: number; actor?: string; from?: string } = {},
  ): Promise<string> {
    const client = await tdb.pool.connect();
    try {
      await client.query('BEGIN');
      const id = await client
        .query<{ id: string }>(
          "INSERT INTO applications (user_id, job_id, ats, state) VALUES ($1, $2, 'greenhouse', 'queued') RETURNING id",
          [owner, jobs[company]],
        )
        .then((r) => r.rows[0]?.id as string);
      await insertTestSnapshot(client, owner, id);
      // Test-only history: triggers off for this transaction (superuser), so the events below can
      // be dated in the past. The product path writes state only through applyTransition.
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query('UPDATE applications SET state = $2 WHERE id = $1', [id, state]);
      const at = `now() - make_interval(days => ${String(opts.daysAgo ?? 1)})`;
      await client.query(
        `INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor, created_at)
         VALUES ($1, $2, 'queued', 'submitted', 'test_seed', 'system', ${at})`,
        [owner, id],
      );
      if (state !== 'submitted')
        await client.query(
          `INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor, created_at)
           VALUES ($1, $2, $3, $4, 'test_seed', $5, ${at} + interval '1 second')`,
          [owner, id, opts.from ?? 'submitted', state, opts.actor ?? 'system'],
        );
      await client.query('COMMIT');
      return id;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
  const stateOf = async (id: string) =>
    (await tdb.pool.query<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))
      .rows[0]?.state;
  const outboxTopics = async (id: string) =>
    (
      await tdb.pool.query<{ topic: string }>(
        "SELECT topic FROM outbox WHERE payload->>'applicationId' = $1 ORDER BY created_at, id",
        [id],
      )
    ).rows.map((r) => r.topic);
  const move = (id: string, event: 'acknowledge' | 'rejected' | 'interview_requested') =>
    worker.withUserTx(user, (tx) =>
      applyTransition(tx, {
        applicationId: id,
        event,
        actor: EMAIL_OUTCOME_ACTOR,
        reason: 'email_signal',
        emailEventId: randomUUID(),
        trace,
      }),
    );
  const undo = (id: string, owner = user) =>
    api.withUserTx(owner, (tx) =>
      applyTransition(tx, {
        applicationId: id,
        event: 'undo_email_outcome',
        actor: `user:${owner}`,
        trace,
      }),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    worker = await loginDataAccess(tdb, 'worker');
    api = await loginDataAccess(tdb, 'app');
    for (const id of [user, other])
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${id}`,
        `${id}@example.test`,
      ]);
    for (const [name, normalized] of [
      ['Acme, Inc.', 'acme'],
      ['Globex', null],
    ] as const) {
      const company = await one(
        'INSERT INTO companies (name, normalized_name) VALUES ($1, $2) RETURNING id',
        [name, normalized],
      );
      jobs[normalized ?? name] = await one(
        "INSERT INTO jobs (title, company_id, terms_flags, content_hash) VALUES ('Engineer', $1, $2::jsonb, $3) RETURNING id",
        [company, JSON.stringify(TEST_TERMS_FLAGS), `h-${name}`],
      );
    }
  });
  afterAll(async () => {
    await worker.close();
    await api.close();
    await tdb.drop();
  });

  it('lists only post-submit, open applications submitted within 60 days, for this user only', async () => {
    const submitted = await seed(user, 'acme', 'submitted');
    const ghosted = await seed(user, 'Globex', 'ghosted');
    await seed(user, 'acme', 'rejected');
    await seed(user, 'acme', 'withdrawn');
    await seed(user, 'acme', 'submitted', { daysAgo: 61 });
    await seed(other, 'acme', 'submitted');
    const pre = await one(
      "INSERT INTO applications (user_id, job_id, ats, state) VALUES ($1, $2, 'greenhouse', 'queued') RETURNING id",
      [user, jobs['acme']],
    );
    const list = await worker.withUserTx(user, (tx) => listOutcomeCandidates(tx, user));
    expect(list.map((c) => c.applicationId).sort()).toEqual([submitted, ghosted].sort());
    expect(list.find((c) => c.applicationId === ghosted)).toEqual({
      applicationId: ghosted,
      state: 'ghosted',
      ats: 'greenhouse',
      company: 'globex',
    });
    expect(list.map((c) => c.applicationId)).not.toContain(pre);
    // Another user's id gets nothing back under RLS, even when asked for by id.
    expect(await worker.withUserTx(other, (tx) => listOutcomeCandidates(tx, user))).toEqual([]);
  });

  it('undo restores the state the email moved from, and its ghost reminder', async () => {
    const id = await seed(user, 'acme', 'submitted');
    await move(id, 'rejected');
    expect(await stateOf(id)).toBe('rejected');
    const before = await outboxTopics(id);
    await undo(id);
    expect(await stateOf(id)).toBe('submitted');
    // Back in submitted, the ghost timer is armed again; no usage is metered for the undo.
    expect((await outboxTopics(id)).slice(before.length)).toContain('workflow.ghost_timer');
    const usage = await tdb.pool.query(
      "SELECT 1 FROM usage_ledger WHERE source_id = $1 AND meter = 'applications_submitted'",
      [id],
    );
    expect(usage.rowCount).toBe(0);
  });

  it('undo after an acknowledgement goes back one step; a second undo is refused', async () => {
    const id = await seed(user, 'acme', 'submitted');
    await move(id, 'acknowledge');
    await move(id, 'interview_requested');
    await undo(id);
    expect(await stateOf(id)).toBe('acknowledged');
    await expect(undo(id)).rejects.toBeInstanceOf(InvalidTransitionError);
    expect(await stateOf(id)).toBe('acknowledged');
  });

  it('refuses undo when the last move was not the email, or is older than 30 days', async () => {
    const manual = await seed(user, 'acme', 'rejected', { actor: `user:${user}` });
    await expect(undo(manual)).rejects.toMatchObject({ code: 'revert_not_allowed' });
    const old = await seed(user, 'acme', 'rejected', { actor: EMAIL_OUTCOME_ACTOR, daysAgo: 31 });
    await expect(undo(old)).rejects.toMatchObject({ code: 'revert_not_allowed' });
    const fresh = await seed(user, 'acme', 'rejected', { actor: EMAIL_OUTCOME_ACTOR, daysAgo: 29 });
    await undo(fresh);
    expect(await stateOf(fresh)).toBe('submitted');
  });

  it('an undo back to submitted never restarts the 60-day window', async () => {
    const id = await seed(user, 'acme', 'submitted', { daysAgo: 61 });
    await tdb.pool.query(
      "INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor) VALUES ($1, $2, 'rejected', 'submitted', 'undo_email_outcome', $3)",
      [user, id, `user:${user}`],
    );
    const list = await worker.withUserTx(user, (tx) => listOutcomeCandidates(tx, user));
    expect(list.map((c) => c.applicationId)).not.toContain(id);
  });

  it('records an outcome: dry run links only; a repeat or backwards move changes nothing', async () => {
    const id = await seed(user, 'acme', 'submitted');
    const email = () =>
      one('INSERT INTO email_events (user_id, gmail_message_id) VALUES ($1, $2) RETURNING id', [
        user,
        randomUUID(),
      ]);
    const record = (
      emailEventId: string,
      event: 'acknowledge' | 'assessment_received',
      live: boolean,
    ) =>
      worker.withUserTx(user, (tx) =>
        recordEmailOutcome(tx, {
          userId: user,
          emailEventId,
          applicationId: id,
          event,
          live,
          trace,
        }),
      );
    const dry = await email();
    expect(await record(dry, 'acknowledge', false)).toBe('linked');
    expect(await stateOf(id)).toBe('submitted');
    const first = await email();
    expect(await record(first, 'assessment_received', true)).toBe('moved');
    const again = await email();
    expect(await record(again, 'acknowledge', true)).toBe('not_applicable');
    expect(await stateOf(id)).toBe('assessment');
    const undoRows = await tdb.pool.query<{ email_event_id: string }>(
      "SELECT email_event_id FROM undo_log WHERE action = 'application_transition' AND user_id = $1 AND email_event_id = ANY($2::uuid[])",
      [user, [dry, first, again]],
    );
    expect(undoRows.rows).toEqual([{ email_event_id: first }]);
    const links = await tdb.pool.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM email_events WHERE linked_application_id = $1',
      [id],
    );
    expect(links.rows[0]?.n).toBe('3');
  });

  it('the email actor fires only its four events, with reason email_signal', async () => {
    const id = await seed(user, 'acme', 'submitted');
    await expect(
      worker.withUserTx(user, (tx) =>
        applyTransition(tx, {
          applicationId: id,
          event: 'withdraw',
          actor: EMAIL_OUTCOME_ACTOR,
          reason: 'email_signal',
          trace,
        }),
      ),
    ).rejects.toMatchObject({ code: 'actor_not_allowed' });
    await expect(
      worker.withUserTx(user, (tx) =>
        applyTransition(tx, {
          applicationId: id,
          event: 'acknowledge',
          actor: EMAIL_OUTCOME_ACTOR,
          trace,
        }),
      ),
    ).rejects.toMatchObject({ code: 'reason_required' });
    expect(await stateOf(id)).toBe('submitted');
  });
});
