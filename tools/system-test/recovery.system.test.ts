/**
 * T-810 journey 6: failures end in a state the user can see and recover from.
 *
 * 1. A user onboards with one match each at four companies.
 * 2. A failed model call. The user's facts carry the scripted failure marker, so the tailor
 *    reply fails the route schema at the gateway. The draft workflow moves the application to
 *    needs_you (draft_failed) and raises an item that says model_failed. No draft is saved.
 * 3. The user fixes the facts and marks the item done. The application drafts again and reaches
 *    review, and the draft cites only the user's own facts.
 * 4. A closed posting. The employer takes down the posting the user applied to, and another one
 *    still in the queue. The application moves to needs_you (job_closed) with an item, and the
 *    queued match leaves the queue. The user withdraws the application, which is the way out
 *    of that state.
 * 5. A dead delivery. While the workflow store refuses new workflows, the user accepts a match:
 *    the draft's outbox delivery fails every retry and goes dead. The application moves to
 *    needs_you (draft_failed) with an item that says delivery_failed, instead of sitting in queued.
 *    An admin requeues the row (audited, with a ticket). The user marks the item done, and the
 *    draft runs and reaches review.
 * 6. No process left loopback, and no S3 field reached a log.
 *
 * The failure is FIXTURE_FAIL_MODEL in fixtures/llm-script: the scripted tailor responder's
 * reply for an input that contains it does not match the route schema. The gateway's own
 * validation decides it is a failure, exactly as for a model.
 *
 * Proves: T-410 (needs-you items for a failed draft and a closed job, and resolving one
 * resumes), T-706 part 2 (closure), T-305 (a closed posting leaves the queue), and the T-712
 * gateway failure path at the system level. Mutation recorded in the PR: making
 * raiseNeedsYou in apps/workers/src/draft/workflow.ts skip the item fails step 2.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { OUTBOX_MAX_ATTEMPTS } from '../../packages/db/src/outbox.js';
import { withSupportTx } from '../../packages/db/src/support.js';
import { FIXTURE_FAIL_MODEL } from '../../fixtures/llm-script/src/index.js';
import { bootSystem, haveDatabase, type System } from './harness.js';
import type { Api } from './session.js';
import { closeJobByRemovingPosting, type ClosureDb } from './steps/closure.js';
import { onboard, postJobs, queued, type Onboarded } from './steps/user.js';
import { waitFor } from './wait.js';

const run = describe.runIf(haveDatabase());

const COMPANIES = [
  { board: 'recov0', company: 'Acme', id: '7400001' },
  { board: 'recov1', company: 'Globex', id: '7400002' },
  { board: 'recov2', company: 'Hooli', id: '7400003' },
  { board: 'recov3', company: 'Initech', id: '7400004' },
] as const;
const TITLE = 'Senior Software Engineer';

interface Fact {
  readonly id: string;
  readonly text: string;
}

run('journey 6: failures end in a visible, recoverable state (T-810)', () => {
  let sys: System | undefined;
  let api: Api | undefined;
  let on: Onboarded | undefined;
  const matchOf = new Map<string, string>();
  let facts: readonly Fact[] = [];
  let failedApp = '';

  const ready = () => {
    if (sys === undefined || api === undefined || on === undefined)
      throw new Error('earlier steps did not run');
    return { s: sys, api, on };
  };
  const appState = async (s: System, id: string) => {
    const r = await s.pool.query<{ state: string; reason: string | null }>(
      `SELECT a.state, (SELECT e.reason FROM application_events e WHERE e.application_id = a.id
                         ORDER BY e.created_at DESC LIMIT 1) AS reason
         FROM applications a WHERE a.id = $1`,
      [id],
    );
    return { state: r.rows[0]?.state ?? 'missing', reason: r.rows[0]?.reason ?? null };
  };
  const waitState = (s: System, id: string, want: string, reason?: string) =>
    waitFor(`application ${want}${reason === undefined ? '' : ` (${reason})`}`, {
      pool: s.pool,
      timeoutMs: 150_000,
      probe: async () => {
        const a = await appState(s, id);
        return {
          done: a.state === want && (reason === undefined || a.reason === reason),
          seen: `application ${a.state} (${a.reason ?? 'no reason'})`,
        };
      },
    });
  const itemFor = async (a: Api, applicationId: string) =>
    (await a.needsYou.list({ query: {} })).items.find(
      (i) => i.applicationId === applicationId && i.kind === 'application',
    );
  const closureDb = (s: System): ClosureDb => ({
    pool: s.pool,
    makeBoardDue: async (id) => {
      await s.pool.query('UPDATE company_boards SET due_at = now() WHERE id = $1', [id]);
    },
    backdateAbsence: async (id, hours) => {
      await s.pool.query(
        `UPDATE jobs SET first_missing_at = first_missing_at - make_interval(hours => $2::int)
           - interval '1 minute' WHERE id = $1`,
        [id, hours],
      );
    },
    job: async (id) => {
      const r = await s.pool.query<{ missing: number; closed: boolean }>(
        'SELECT missing_count AS missing, closed_at IS NOT NULL AS closed FROM jobs WHERE id = $1',
        [id],
      );
      return { missingCount: r.rows[0]?.missing ?? 0, closed: r.rows[0]?.closed ?? false };
    },
    application: (id) => appState(s, id),
  });
  /** The job's board, as discovery stored it. */
  const boardOf = async (s: System, jobId: string) => {
    const r = await s.pool.query<{ board: string; slug: string }>(
      `SELECT b.id AS board, b.slug FROM jobs j JOIN company_boards b ON b.id = j.board_id
        WHERE j.id = $1`,
      [jobId],
    );
    const row = r.rows[0];
    if (row === undefined) throw new Error('the job has no board');
    return row;
  };
  /** Every posting left on a board when one is taken down: an unrelated one, so it is never empty. */
  const officeManager = (slug: string) => ({
    id: '9100006',
    title: 'Office Manager',
    description: 'The company is hiring an office manager for its Springfield office.',
    applyUrl: `https://127.0.0.1:4443/greenhouse/${slug}/jobs/9100006`,
  });

  beforeAll(async () => {
    sys = await bootSystem();
  }, 420_000);
  afterEach((t) => {
    if (t.task.result?.state === 'fail') sys?.dump();
  });
  afterAll(async () => {
    await sys?.finish();
  }, 60_000);

  it('1. a user onboards with one match each at four companies', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const s = sys;
    // Postings first: matching runs at most once an hour per profile for new jobs (T-705).
    for (const c of COMPANIES)
      await postJobs(s.fixtures, s.pool, {
        board: c.board,
        company: c.company,
        jobs: [{ id: c.id, title: TITLE }],
      });
    await waitFor('every posting enriched', {
      pool: s.pool,
      timeoutMs: 150_000,
      probe: async () => {
        const r = await s.pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM jobs WHERE enrich_status = 'done'`,
        );
        const n = r.rows[0]?.n ?? 0;
        return { done: n >= COMPANIES.length, seen: `${String(n)} enriched` };
      },
    });
    api = (await s.signInAs('riley.recovery@autopilot.test')).api;
    on = await onboard(api, s.pool, { first: 'Riley' });
    const q = await queued(api, s.pool, on.profileId, COMPANIES.length);
    for (const item of q.items) if (item.company !== null) matchOf.set(item.company, item.matchId);
    expect([...matchOf.keys()].sort()).toEqual(COMPANIES.map((c) => c.company).sort());
    const bank = await api.experience.get({});
    facts = bank.items.flatMap((it) => it.facts).map((f) => ({ id: f.id, text: f.text }));
    expect(facts.length).toBeGreaterThan(0);
  });

  it('2. a failed model call moves the application to needs_you with an item', async () => {
    const { s, api } = ready();
    for (const f of facts)
      await api.experience.factUpdate({
        params: { factId: f.id },
        body: { text: `${f.text} ${FIXTURE_FAIL_MODEL}`, verified: true },
      });
    const accepted = await api.queue.accept({ params: { matchId: matchOf.get('Acme') ?? '' } });
    failedApp = accepted.applicationId;
    await waitState(s, failedApp, 'needs_you', 'draft_failed');
    const item = await itemFor(api, failedApp);
    expect(item, 'the user sees an item for the application').toBeDefined();
    expect(item?.reason).toBe('model_failed');
    expect(item?.job?.company).toBe('Acme');
    const drafts = await s.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM application_drafts WHERE application_id = $1',
      [failedApp],
    );
    expect(drafts.rows[0]?.n, 'no partial draft was saved').toBe(0);
    const { userId } = await api.auth.me({});
    const calls = await s.pool.query<{ outcome: string }>(
      'SELECT outcome FROM llm_calls WHERE user_id = $1',
      [userId],
    );
    expect(
      calls.rows.map((r) => r.outcome),
      'the gateway rejected the reply',
    ).toContain('schema_invalid');
  });

  it('3. after the user fixes the facts and marks it done, the draft reaches review', async () => {
    const { s, api } = ready();
    for (const f of facts)
      await api.experience.factUpdate({
        params: { factId: f.id },
        body: { text: f.text, verified: true },
      });
    const item = await itemFor(api, failedApp);
    if (item === undefined) throw new Error('no item to resolve');
    const res = await api.needsYou.resolve({
      params: { itemId: item.id },
      body: { action: 'done' },
    });
    expect(res.resolution).toBe('done');
    await waitState(s, failedApp, 'awaiting_review');
    expect(await itemFor(api, failedApp), 'the item is gone').toBeUndefined();
    const review = await api.applications.review({ params: { applicationId: failedApp } });
    const ids = new Set(facts.map((f) => f.id));
    const bullets = review.resume.sections.flatMap((sec) => sec.bullets);
    expect(bullets.length, 'the tailored resume has bullets').toBeGreaterThan(0);
    for (const b of bullets) {
      expect(b.factIds.length, `"${b.text}" cites a fact`).toBeGreaterThan(0);
      for (const id of b.factIds) expect(ids.has(id), `"${b.text}" cites ${id}`).toBe(true);
      expect(b.text, 'the fixed fact text').not.toContain(FIXTURE_FAIL_MODEL);
    }
  });

  it('4. a closed posting raises an item on the application and leaves the queue', async () => {
    const { s, api, on } = ready();
    const accepted = await api.queue.accept({ params: { matchId: matchOf.get('Globex') ?? '' } });
    const applied = accepted.applicationId;
    await waitState(s, applied, 'awaiting_review');
    const appJob = await s.pool.query<{ job: string }>(
      'SELECT job_id AS job FROM applications WHERE id = $1',
      [applied],
    );
    const jobId = appJob.rows[0]?.job ?? '';
    const board = await boardOf(s, jobId);
    const out = await closeJobByRemovingPosting({
      db: closureDb(s),
      boards: s.fixtures.boards,
      board: { id: board.board, vendor: 'greenhouse', token: board.slug },
      jobId,
      remaining: [officeManager(board.slug)],
      applicationId: applied,
    });
    expect(out.after).toEqual({ state: 'needs_you', reason: 'job_closed' });
    const item = await itemFor(api, applied);
    expect(item?.reason, 'the user sees why').toBe('job_closed');

    // The match still in the queue: its posting goes too, and the queue drops it.
    const queuedMatch = matchOf.get('Hooli') ?? '';
    const before = await api.queue.list({ params: { profileId: on.profileId }, query: {} });
    const hooli = before.items.find((i) => i.matchId === queuedMatch);
    if (hooli === undefined) throw new Error('the Hooli match is not queued');
    const hooliBoard = await boardOf(s, hooli.jobId);
    await closeJobByRemovingPosting({
      db: closureDb(s),
      boards: s.fixtures.boards,
      board: { id: hooliBoard.board, vendor: 'greenhouse', token: hooliBoard.slug },
      jobId: hooli.jobId,
      remaining: [officeManager(hooliBoard.slug)],
      applicationId: applied,
    });
    const after = await api.queue.list({ params: { profileId: on.profileId }, query: {} });
    expect(
      after.items.map((i) => i.matchId),
      'a closed posting leaves the queue',
    ).not.toContain(queuedMatch);

    // The way out: withdraw the application on the closed job.
    if (item === undefined) throw new Error('no item to resolve');
    const res = await api.needsYou.resolve({
      params: { itemId: item.id },
      body: { action: 'withdraw' },
    });
    expect(res.outcome).toBe('withdrawn');
    await waitState(s, applied, 'withdrawn');
  });

  it('5. a dead draft delivery ends in an item, and the user can retry it', async () => {
    const { s, api } = ready();
    // The workflow store refuses new workflows, as it would during an outage of its database.
    await s.pool.query('REVOKE INSERT ON dbos.workflow_status FROM autopilot_worker');
    let applicationId = '';
    let rowId = '';
    try {
      const accepted = await api.queue.accept({
        params: { matchId: matchOf.get('Initech') ?? '' },
      });
      applicationId = accepted.applicationId;
      // Each retry waits 30 s, 60 s, ... in real time; the harness stands in for the clock by
      // making the row due again after each failed attempt, until the budget is spent.
      for (let attempt = 1; attempt <= OUTBOX_MAX_ATTEMPTS; attempt += 1) {
        const row = await waitFor(`draft delivery attempt ${String(attempt)} failed`, {
          pool: s.pool,
          timeoutMs: 60_000,
          probe: async () => {
            const r = await s.pool.query<{ id: string; status: string; attempts: number }>(
              `SELECT id, status, attempts FROM outbox
                WHERE topic = 'workflow.draft' AND payload->>'applicationId' = $1`,
              [applicationId],
            );
            const o = r.rows[0] ?? { id: '', status: 'missing', attempts: 0 };
            const settled =
              o.attempts >= attempt && (o.status === 'dead' || o.status === 'pending');
            return {
              done: settled,
              seen: `${o.status} after ${String(o.attempts)}`,
              value: o,
            };
          },
        });
        if (row === undefined) throw new Error('no outbox row');
        rowId = row.id;
        if (row.status === 'dead') break;
        await s.pool.query('UPDATE outbox SET available_at = now() WHERE id = $1', [row.id]);
        await s.pool.query("SELECT pg_notify('outbox_ready', '')");
      }
    } finally {
      await s.pool.query('GRANT INSERT ON dbos.workflow_status TO autopilot_worker');
    }
    const dead = await s.pool.query<{ status: string }>('SELECT status FROM outbox WHERE id = $1', [
      rowId,
    ]);
    expect(dead.rows[0]?.status, 'the delivery spent its retries').toBe('dead');

    // The user is told, instead of the application sitting in queued.
    await waitState(s, applicationId, 'needs_you', 'draft_failed');
    const item = await itemFor(api, applicationId);
    expect(item?.reason, 'the user sees why').toBe('delivery_failed');

    // Support requeues the row through the admin's own function: audited, with a ticket.
    const staffId = randomUUID();
    await s.pool.query(
      `INSERT INTO staff_users (id, email, role) VALUES ($1, 'ops.recovery@autopilot.test', 'admin')`,
      [staffId],
    );
    const support = await s.databaseAs('support');
    // A W3C trace id: audit_events.trace_id only takes 32 lowercase hex characters (T-805).
    const traceId = randomBytes(16).toString('hex');
    const requeued = await withSupportTx(support, { staffId, traceId }, (tx) =>
      tx.requeueOutbox(rowId, 'SUP-810'),
    );
    expect(requeued).toBe(true);
    const audit = await s.pool.query<{ actor: string; trace_id: string | null }>(
      `SELECT actor, trace_id FROM audit_events WHERE action = 'support.outbox.requeue' AND target_id = $1`,
      [rowId],
    );
    expect(audit.rows[0]?.actor).toBe(`support:${staffId}`);
    expect(audit.rows[0]?.trace_id, 'the requeue is audited under the caller trace').toBe(traceId);

    // The user's retry: the item is done, the draft runs, and the application reaches review.
    if (item === undefined) throw new Error('no item to resolve');
    await api.needsYou.resolve({ params: { itemId: item.id }, body: { action: 'done' } });
    await waitState(s, applicationId, 'awaiting_review');
    expect(await itemFor(api, applicationId), 'the item is gone').toBeUndefined();
  }, 170_000);

  it('6. no process left loopback and no S3 field reached a log (T-810 AC 1, 3)', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const { egress, s3 } = await sys.finish();
    expect(egress.missing, 'every process printed the egress guard exit line').toEqual([]);
    expect(egress.refused, 'no connection off loopback').toEqual({});
    expect(s3, 'no S3 field or value in any log').toEqual([]);
  }, 60_000);
});
