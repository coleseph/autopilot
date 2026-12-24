/**
 * T-706 AC 5 on real Postgres: a queued application on a job that closes surfaces in needs-you with
 * reason `job_closed`, through the state machine, for the right user only. Applications that
 * are finished, on open jobs, or already in needs_you are left alone; a second run does nothing.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';
import { InvalidTransitionError } from '@autopilot/core';
import { applyTransition, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runClosedJobSweep } from './closed-jobs.js';

const it = originIt(vitestIt);

const TERMS = JSON.stringify({
  v: 1,
  source: 'fixture_ats',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
});

describe.skipIf(DATABASE_URL === undefined)('T-706 applications on a closed job', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  let openJob = '';
  let closedJob = '';

  const one = async (text: string, values: unknown[] = []): Promise<string> => {
    const id = (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id;
    if (id === undefined) throw new Error('no row');
    return id;
  };
  /** An application inserted as queued, then walked to `events` through the real state machine. */
  const app = async (
    userId: string,
    jobId: string,
    events: readonly ('start_draft' | 'raise_needs_you' | 'withdraw')[] = [],
  ): Promise<string> => {
    const id = await one(
      "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1, $2, 'queued', 'one_tap', 'greenhouse') RETURNING id",
      [userId, jobId],
    );
    for (const event of events)
      await data.withSystemTx(
        { scope: 'workflow_step', userId, reason: 'test setup', trace: testTraceOrigin() },
        (tx) =>
          applyTransition(tx, {
            applicationId: id,
            event,
            actor: 'system',
            ...(event === 'raise_needs_you' ? { reason: 'missing_answer' as const } : {}),
            trace: testTraceOrigin(),
          }),
      );
    return id;
  };
  const stateOf = async (id: string): Promise<string | undefined> =>
    (await tdb.pool.query<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))
      .rows[0]?.state;
  const items = async (id: string) =>
    (
      await tdb.pool.query<{ reason: string; kind: string; user_id: string }>(
        'SELECT reason, kind, user_id FROM needs_you_items WHERE application_id = $1 AND resolved_at IS NULL',
        [id],
      )
    ).rows;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_${n}`,
        `${n}@example.test`,
      ]);
    const company = await one("INSERT INTO companies (name) VALUES ('Example Co') RETURNING id");
    const job = (hash: string, closed: boolean): Promise<string> =>
      one(
        `INSERT INTO jobs (title, company_id, terms_flags, content_hash, closed_at)
         VALUES ('Engineer', $1, $2::jsonb, $3, ${closed ? "now() - interval '1 minute'" : 'NULL'}) RETURNING id`,
        [company, TERMS, hash],
      );
    openJob = await job('open', false);
    closedJob = await job('closed', true);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('moves queued applications on a closed job to needs_you, once, for the right users', async () => {
    const queuedA = await app(a, closedJob);
    const draftedB = await app(b, closedJob, ['start_draft']);
    const onOpen = await app(a, openJob);
    const withdrawn = await app(a, closedJob, ['withdraw']);
    const alreadyWaiting = await app(b, closedJob, ['start_draft', 'raise_needs_you']);

    const first = await runClosedJobSweep({ data });
    expect(first).toEqual({ raised: 2, skipped: 0, skippedIds: [] });
    expect(await stateOf(queuedA)).toBe('needs_you');
    expect(await stateOf(draftedB)).toBe('needs_you');
    expect(await items(queuedA)).toEqual([
      { reason: 'job_closed', kind: 'application', user_id: a },
    ]);
    expect(await items(draftedB)).toEqual([
      { reason: 'job_closed', kind: 'application', user_id: b },
    ]);
    expect(await stateOf(onOpen)).toBe('queued');
    expect(await stateOf(withdrawn)).toBe('withdrawn');
    expect(await stateOf(alreadyWaiting)).toBe('needs_you');
    expect(await items(alreadyWaiting)).toEqual([]);

    const ev = await tdb.pool.query<{ actor: string; reason: string }>(
      "SELECT actor, reason FROM application_events WHERE application_id = $1 AND event = 'raise_needs_you'",
      [queuedA],
    );
    expect(ev.rows).toEqual([{ actor: 'worker:job_closure', reason: 'job_closed' }]);

    expect(await runClosedJobSweep({ data })).toEqual({ raised: 0, skipped: 0, skippedIds: [] });
  });

  it('skips and reports an application that moved on after the listing', async () => {
    const racing = await app(a, closedJob, ['start_draft']);
    const seen: string[] = [];
    const racy: DataAccess = {
      ...data,
      withSystemTx: async (req, fn) => {
        const out = await data.withSystemTx(req, fn);
        if (req.scope === 'job_closure')
          await data.withSystemTx(
            { scope: 'workflow_step', userId: a, reason: 'test race', trace: testTraceOrigin() },
            (tx) =>
              applyTransition(tx, {
                applicationId: racing,
                event: 'withdraw',
                actor: 'system',
                trace: testTraceOrigin(),
              }),
          );
        return out;
      },
    };
    const res = await runClosedJobSweep({ data: racy, onSkipped: (ids) => seen.push(...ids) });
    expect(res).toMatchObject({ raised: 0, skipped: 1, skippedIds: [racing] });
    expect(seen).toEqual([racing]);
    expect(await items(racing)).toEqual([]);
  });

  it('leaves a workflow that holds the application a legal, quiet next step (T-706 review 3)', async () => {
    const drafting = await app(a, closedJob, ['start_draft']);
    await runClosedJobSweep({ data });
    expect(await stateOf(drafting)).toBe('needs_you');
    // The workflow's next step (transitionStep) maps this error to not_applicable and ends cleanly.
    await expect(
      data.withSystemTx(
        { scope: 'workflow_step', userId: a, reason: 'test', trace: testTraceOrigin() },
        (tx) =>
          applyTransition(tx, {
            applicationId: drafting,
            event: 'draft_ready',
            actor: 'worker:test',
            trace: testTraceOrigin(),
          }),
      ),
    ).rejects.toBeInstanceOf(InvalidTransitionError);
    expect(await items(drafting)).toHaveLength(1);
    expect(await runClosedJobSweep({ data })).toMatchObject({ raised: 0, skipped: 0 });
    expect(await items(drafting)).toHaveLength(1);
  });

  it('is refused outside the job_closure scope', async () => {
    await expect(
      data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, (tx) =>
        tx.execute(sql`SELECT * FROM app_closed_job_applications(10)`),
      ),
    ).rejects.toThrow();
  });
});
