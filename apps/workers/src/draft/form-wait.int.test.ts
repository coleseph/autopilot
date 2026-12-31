/**
 * T-821 D8 on real Postgres with DBOS in-process: `application.draft` waits while the crawl is
 * still reading the job's application form, starts by itself once it is read, asks the person
 * only after a day, and ends when the posting's page is gone. Nothing is drafted meanwhile.
 */
import { randomUUID } from 'node:crypto';
import type { DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { configureEngine, launchEngine, shutdownEngine } from '../workflows/engine.js';
import type { DraftDeps } from './draft.js';
import { FORM_WAIT_MAX_MS } from './form-wait.js';
import { registerDraftWorkflow, type DraftWorkflowResult } from './workflow.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('application.draft waits for the form (T-821)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let workflow: ReturnType<typeof registerDraftWorkflow>;
  const user = randomUUID();
  let board = '';
  const sleeps: number[] = [];
  const tailorCalls: string[] = [];
  let held = 0;
  /** What happens while the workflow sleeps; each test sets it. */
  let duringSleep: (nth: number) => Promise<void> = () => Promise.resolve();

  const q = async <T extends object>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T & Record<string, unknown>>(text, values)).rows;
  /** A job whose detail is waiting in the queue, and a queued application for it. */
  const queuedApp = async (): Promise<{ app: string; job: string }> => {
    const job = (
      await q<{ id: string }>(
        `INSERT INTO jobs (title, terms_flags, content_hash, board_id, external_id)
         VALUES ('Backend Engineer', $1::jsonb, $2, $3, $2) RETURNING id`,
        [JSON.stringify(TEST_TERMS_FLAGS), randomUUID(), board],
      )
    )[0]?.id as string;
    await q(
      `INSERT INTO posting_detail_queue
         (job_id, board_id, crawl_lane, host_key, detail_ref, listing_hash, reason, priority,
          queued_at, claim_at, lease_seq)
       SELECT $1, b.id, b.crawl_lane, b.host_key, '{"v":1}'::jsonb, 'h', 'new', 1, now(), now(),
              nextval('posting_detail_lease_seq')
         FROM company_boards b WHERE b.id = $2`,
      [job, board],
    );
    const app = (
      await q<{ id: string }>(
        `INSERT INTO applications (user_id, job_id, state, lane, ats)
         VALUES ($1, $2, 'queued', 'one_tap', 'greenhouse') RETURNING id`,
        [user, job],
      )
    )[0]?.id as string;
    return { app, job };
  };
  const stateOf = async (id: string) =>
    (await q<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))[0]?.state;
  const events = async (id: string) =>
    (
      await q<{ event: string }>(
        'SELECT event FROM application_events WHERE application_id = $1 ORDER BY created_at, id',
        [id],
      )
    ).map((e) => e.event);
  const run = (applicationId: string) =>
    workflow.run(
      { applicationId, userId: user },
      { workflowId: `draft-${randomUUID()}` },
    ) as Promise<DraftWorkflowResult>;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(`/${tdb.name}`, DATABASE_URL).href;
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      'fw@x.test',
    ]);
    board = (
      await q<{ id: string }>(
        "INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', 't821-wait') RETURNING id",
      )
    )[0]?.id as string;
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    const deps: DraftDeps = {
      data,
      gateway: {} as never,
      matcher: { match: () => Promise.resolve({ kind: 'unknown' }) },
      routeOpen: () => Promise.resolve(false),
      // The draft itself is not under test: it stops at once, which shows that it started.
      tailor: (_d, r) => {
        tailorCalls.push(r.jobId);
        return Promise.resolve({ kind: 'needs_you', reason: 'over_budget' });
      },
      cover: () => Promise.reject(new Error('not reached')),
      formWaitSleep: (ms) => {
        sleeps.push(ms);
        return duringSleep(sleeps.length);
      },
      onFormHeld: () => {
        held += 1;
      },
    };
    configureEngine({ systemDatabaseUrl: url, logLevel: 'error' });
    workflow = registerDraftWorkflow(deps);
    await launchEngine();
  }, 60_000);
  afterAll(async () => {
    await shutdownEngine();
    await data.close();
    await tdb.drop();
  });
  beforeEach(() => {
    sleeps.length = 0;
    tailorCalls.length = 0;
    held = 0;
    duringSleep = () => Promise.resolve();
  });

  it('T-821 AC 4: nothing is drafted while the form is being read, and the draft starts by itself when it is', async () => {
    const { app, job } = await queuedApp();
    duringSleep = async (nth) => {
      // Still queued and untouched while it waits.
      expect(await stateOf(app)).toBe('queued');
      expect(tailorCalls).toEqual([]);
      // The crawl reads the detail during the third wait: its queue row is deleted.
      if (nth === 3) await q('DELETE FROM posting_detail_queue WHERE job_id = $1', [job]);
    };
    expect(await run(app)).toEqual({ kind: 'needs_you', reason: 'over_budget' });
    // One minute, doubling: the workflow looked again by itself.
    expect(sleeps).toEqual([60_000, 120_000, 240_000]);
    expect(tailorCalls).toEqual([job]);
    expect((await events(app))[0]).toBe('start_draft');
    expect(held).toBe(0);
  });

  it('asks the person only after a day, with the reason, and never drafts', async () => {
    const { app } = await queuedApp();
    expect(await run(app)).toEqual({ kind: 'needs_you', reason: 'form_being_read' });
    const waited = sleeps.reduce((a, b) => a + b, 0);
    expect(waited).toBeGreaterThanOrEqual(FORM_WAIT_MAX_MS);
    expect(waited).toBeLessThan(FORM_WAIT_MAX_MS + 30 * 60_000);
    expect(Math.max(...sleeps)).toBe(30 * 60_000);
    expect(tailorCalls).toEqual([]);
    expect(await stateOf(app)).toBe('needs_you');
    expect(await events(app)).toEqual(['raise_needs_you']);
    expect(
      await q<{ reason: string }>('SELECT reason FROM needs_you_items WHERE application_id = $1', [
        app,
      ]),
    ).toEqual([{ reason: 'form_being_read' }]);
    // Held over an hour: reported once, not on every look.
    expect(held).toBe(1);
  });

  it('ends without drafting when the posting’s page is gone, or the form was given up', async () => {
    const gone = await queuedApp();
    await q("UPDATE posting_detail_queue SET state = 'gone' WHERE job_id = $1", [gone.job]);
    expect(await run(gone.app)).toEqual({ kind: 'ended', at: 'form_wait', state: 'posting_gone' });
    expect(await stateOf(gone.app)).toBe('queued');
    expect(tailorCalls).toEqual([]);
    expect(sleeps).toEqual([]);

    // Given up: the person can still apply on the employer's page, so the draft goes ahead.
    const page = await queuedApp();
    await q("UPDATE posting_detail_queue SET state = 'given_up' WHERE job_id = $1", [page.job]);
    expect(await run(page.app)).toEqual({ kind: 'needs_you', reason: 'over_budget' });
    expect(tailorCalls).toEqual([page.job]);
    expect(sleeps).toEqual([]);
  });
});
