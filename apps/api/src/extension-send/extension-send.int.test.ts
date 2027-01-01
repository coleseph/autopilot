/**
 * T-957 part 1b against real Postgres 16: the paired browser's four steps through the HTTP routes.
 * The target is a real hiring system's address with a production deployment injected, so SubmitGate
 * answers as it would live; nothing here opens a page or sends a request to one.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import type { ExtensionPageFacts } from '@autopilot/contracts';
import { UserKey } from '@autopilot/crypto';
import {
  applyTransition,
  recordFormSchema,
  type DataAccess,
  type DataAccessHandle,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  inOrder,
  loginDataAccess,
  pairBrowser,
  seedSendablePosting,
  setRouteAudience,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import { installTestTracer, originIt } from '@autopilot/observability/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { browserApp, grantSends, PROD, queueSend, STAGING } from '../../test/extension-send-app';
import { confirmTermsForTest, EMAIL_ONLY_FORM } from '../../test/terms';
import type { Database } from '../deps';
import { createSendApprovalService } from '../send-approval/service';

const it = originIt(vitestIt);
const A = randomUUID();
const B = randomUUID();
const [LAPTOP, DESKTOP] = [randomUUID(), randomUUID()];
const JOB_URL = 'https://boards.greenhouse.io/acme/jobs/123';
const PAGE: ExtensionPageFacts = {
  url: JOB_URL,
  checkClass: 'none',
  signedIn: false,
  issueKinds: [],
};
interface Attempt {
  readonly token: string;
  readonly attemptId: string;
  readonly applicationId: string;
}

describe.skipIf(DATABASE_URL === undefined)('T-957 the browser sends an application', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let worker: DataAccessHandle;
  let app: FastifyInstance;
  let profileId = '';
  let baseJob = '';
  const world = { deployment: PROD, killed: false, minute: Date.now() };

  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;
  const one = async <T extends object>(sql: string, args: unknown[] = []): Promise<T> => {
    const row = (await q<T>(sql, args))[0];
    if (row === undefined) throw new Error('no row');
    return row;
  };

  const waiting = () => queueSend(tdb.pool, data, { userId: A, jobId: baseJob, profileId });
  const grant = () => grantSends(data, A, profileId);

  const call = (step: string, body?: object, who: { user?: string; pid?: string } = {}) =>
    app.inject({
      method: 'POST',
      url: `/v1/extension/send/${step}`,
      headers: { 'x-test-user': who.user ?? A, 'x-test-pid': who.pid ?? LAPTOP },
      ...(body === undefined ? {} : { payload: body }),
    });
  const next = async (pid = LAPTOP) =>
    (await call('next', undefined, { pid })).json<{ attempt?: Attempt; idle?: string }>();
  const claim = async (): Promise<Attempt> => {
    const { attempt } = await next();
    if (attempt === undefined) throw new Error('nothing was handed out');
    return attempt;
  };
  const permit = async (a: Attempt, page: Partial<ExtensionPageFacts> = {}) =>
    (await call('permit', { token: a.token, page: { ...PAGE, ...page } })).json<{
      permit?: string;
      refused?: string;
      env?: string;
    }>();
  const redeem = (a: Attempt, p: string, page: Partial<ExtensionPageFacts> = {}, who = {}) =>
    call('redeem', { token: a.token, permit: p, page: { ...PAGE, ...page } }, who);
  const report = async (a: Attempt, outcome: string) =>
    (await call('result', { token: a.token, outcome })).statusCode;
  /** An application that waits, claimed and permitted. */
  const permitted = async () => {
    const id = await waiting();
    const a = await claim();
    expect(a.applicationId).toBe(id);
    const { permit: p } = await permit(a);
    if (p === undefined) throw new Error('no permit');
    return { id, a, p };
  };
  const sending = async () => {
    const s = await permitted();
    expect((await redeem(s.a, s.p)).json()).toEqual({ go: true });
    return s;
  };

  /** Nothing waits any more: what is left goes to the person. */
  const clear = async () => {
    const left = await q<{ id: string }>("SELECT id FROM applications WHERE state = 'auto_ready'");
    await data.withUserTx(A, async (tx) => {
      for (const { id } of left)
        await applyTransition(tx, {
          applicationId: id,
          event: 'demote_lane',
          actor: 'system',
          reason: 'lane_policy',
          trace: testTraceOrigin(),
        });
    });
  };

  const head = (id: string) =>
    one<{ state: string; lane: string }>('SELECT state, lane FROM applications WHERE id = $1', [
      id,
    ]);
  const reasons = async (a: Attempt) =>
    (
      await q<{ reason: string }>(
        "SELECT reason FROM audit_events WHERE action = 'application.send_permit.refused' AND target_id = $1 ORDER BY created_at",
        [a.attemptId],
      )
    ).map((r) => r.reason);
  const items = async (id: string) =>
    (
      await q<{ reason: string }>(
        'SELECT reason FROM needs_you_items WHERE application_id = $1 AND resolved_at IS NULL',
        [id],
      )
    ).map((r) => r.reason);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    worker = await loginDataAccess(tdb, 'worker');
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const)
      await q(
        "INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2::text, $2 || '@x.test')",
        [id, n],
      );
    // T-998: nothing is sent until the person has said who they work for now.
    await q("INSERT INTO employer_answers (user_id, kind) VALUES ($1, 'none')", [A]);
    const seeded = await seedSendablePosting(tdb.pool, {
      userId: A,
      jobUrl: JOB_URL,
      termsFlags: TEST_TERMS_FLAGS,
    });
    baseJob = seeded.jobId;
    profileId = seeded.profileId;
    await worker.withSystemTx(
      { scope: 'application_runner', userId: A, reason: 'test', trace: testTraceOrigin() },
      (tx) =>
        recordFormSchema(tx, {
          jobId: baseJob,
          ats: 'greenhouse',
          signature: 'form:test',
          source: 'api',
          schema: EMAIL_ONLY_FORM,
        }),
    );
    await confirmTermsForTest(tdb, 'greenhouse');
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    installTestTracer();
    app = await browserApp(db, new UserKey(A, 1, randomBytes(32)), world);
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await worker.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    world.deployment = PROD;
    world.killed = false;
    world.minute += 61_000;
    // Each test starts with nothing waiting and every switch open.
    await clear();
    await setRouteAudience(tdb.pool, 'extension', 'everyone');
    await q('DELETE FROM extension_pairings');
    await pairBrowser(tdb.pool, A);
    await grant();
  });

  it('T-957 AC 1: claimed, permitted, redeemed and reported once', async () => {
    const { id, a, p } = await sending();
    expect((await head(id)).state).toBe('submitting');
    expect(await report(a, 'submitted')).toBe(200);
    expect((await head(id)).state).toBe('submitted');
    // The browser restarts between the click and the report, and says it again.
    for (const said of ['submitted', 'unclear']) expect(await report(a, said)).toBe(409);
    expect((await redeem(a, p)).statusCode).toBe(403);
    const events = await q<{ event: string; actor: string }>(
      "SELECT event, actor FROM application_events WHERE application_id = $1 AND event IN ('start_submit', 'submit_succeeded')",
      [id],
    );
    expect(events.map((e) => e.event).sort()).toEqual(['start_submit', 'submit_succeeded']);
    expect(events.every((e) => e.actor === 'worker:extension_send')).toBe(true);
    expect(
      await q('SELECT runtime, outcome FROM attempt_traces WHERE application_id = $1', [id]),
    ).toEqual([{ runtime: 'extension', outcome: 'submitted' }]);
    expect(await next()).toEqual({ idle: 'nothing_waiting' });
  });

  it('T-1014: a second address is not handed to a browser, which cannot use one yet', async () => {
    const id = await waiting();
    await q('UPDATE application_answers SET answer_ref = $2 WHERE application_id = $1', [
      id,
      `jobs_email:${profileId}`,
    ]);
    const attempt = await claim();
    expect(JSON.stringify(attempt)).toContain('a+jobs@x.test');
    expect(attempt).not.toHaveProperty('fallbacks');
  });

  it('hands out one at a time, the oldest first, and takes back what a browser lost', async () => {
    const [first, second] = [await waiting(), await waiting()];
    const a = await claim();
    expect(a.applicationId).toBe(first);
    expect(await next(DESKTOP)).toEqual({ idle: 'busy' });
    // The same browser asks again only when it lost the attempt: the old token is dead.
    for (let i = 0; i < 2; i++) expect((await claim()).applicationId).toBe(first);
    expect(await permit(a)).not.toHaveProperty('permit');
    // Three lost attempts, and the person sends it; the next one is not held up.
    expect((await claim()).applicationId).toBe(second);
    expect(await head(first)).toEqual({ state: 'awaiting_review', lane: 'one_tap' });
  });

  it('nothing is handed out while the switches are off, and nothing moves for a kill switch', async () => {
    const id = await waiting();
    world.killed = true;
    expect(await next()).toEqual({ idle: 'stopped' });
    expect((await head(id)).state).toBe('auto_ready');
    world.killed = false;
    await setRouteAudience(tdb.pool, 'extension', 'nobody');
    await setRouteAudience(tdb.pool, 'runner', 'everyone');
    expect(await next()).toEqual({ idle: 'nothing_waiting' });
    expect((await head(id)).state).toBe('auto_ready'); // the runner may still send it
    await setRouteAudience(tdb.pool, 'runner', 'nobody');
    expect(await next()).toEqual({ idle: 'nothing_waiting' });
    expect(await head(id)).toEqual({ state: 'awaiting_review', lane: 'one_tap' });
  });

  it('T-957 AC 2: outside production no permit is issued for a real employer', async () => {
    const id = await waiting();
    const a = await claim();
    world.deployment = STAGING;
    expect(await permit(a)).toEqual({ refused: 'target_refused' });
    expect(await reasons(a)).toEqual(['target_refused']);
    expect((await head(id)).state).toBe('auto_ready');
    // A permit of one environment is worth nothing in another.
    world.deployment = PROD;
    const b = await claim();
    const { permit: p, env } = await permit(b);
    expect(env).toBe('prod');
    world.deployment = STAGING;
    expect((await redeem(b, p ?? '')).statusCode).toBe(403);
    expect(await reasons(b)).toEqual(['permit_other_env']);
  });

  it('T-957 AC 3: a replayed, expired or mismatched permit is one 403, with its reason on record', async () => {
    const used = await sending();
    expect((await redeem(used.a, used.p)).statusCode).toBe(403);
    expect(await reasons(used.a)).toEqual(['permit_used']);
    await report(used.a, 'not_clicked');

    const late = await permitted();
    await q('ALTER TABLE send_permits DISABLE TRIGGER USER');
    await q(
      "UPDATE send_permits SET created_at = created_at - interval '61 seconds', expires_at = expires_at - interval '61 seconds' WHERE attempt_id = $1",
      [late.a.attemptId],
    );
    await q('ALTER TABLE send_permits ENABLE TRIGGER USER');
    const answers = [await redeem(late.a, late.p)];
    expect(await reasons(late.a)).toEqual(['permit_expired']);
    await clear();

    const cases = [
      ['permit_unknown', (s: { a: Attempt }) => redeem(s.a, 'x'.repeat(43))],
      ['permit_other_attempt', (s: { a: Attempt }) => redeem(s.a, late.p)],
      [
        'permit_other_page',
        (s: { a: Attempt; p: string }) =>
          redeem(s.a, s.p, { url: 'https://boards.greenhouse.io/other/jobs/123' }),
      ],
    ] as const;
    for (const [reason, attack] of cases) {
      const s = await permitted();
      answers.push(await attack(s));
      expect(await reasons(s.a)).toEqual([reason]);
      // The permit died with its attempt: the honest call is refused as well.
      expect((await redeem(s.a, s.p)).statusCode).toBe(403);
      expect((await head(s.id)).state).toBe('auto_ready');
      await clear();
    }
    // Another browser of the same person, and another person, with every other secret right.
    const own = await permitted();
    answers.push(await redeem(own.a, own.p, {}, { pid: DESKTOP }));
    expect(await reasons(own.a)).toEqual(['permit_other_browser']);
    answers.push(await redeem(own.a, own.p, {}, { user: B }));
    // An access token without its browser is itself no good, so that one is a 401.
    expect((await redeem(own.a, own.p, {}, { pid: 'none' })).statusCode).toBe(401);
    for (const r of answers)
      expect([r.statusCode, r.json<{ error: { code: string } }>().error.code]).toEqual([
        403,
        'forbidden',
      ]);
    // None of that cost the right browser its permit.
    expect((await redeem(own.a, own.p)).json()).toEqual({ go: true });
    await report(own.a, 'not_clicked');
  });

  it('T-957 AC 4: a switch, the kill switch or a withdrawal after the permit stops the send', async () => {
    const closed = await permitted();
    await setRouteAudience(tdb.pool, 'extension', 'nobody');
    expect((await redeem(closed.a, closed.p)).json()).toEqual({ refused: 'route_closed' });
    expect((await head(closed.id)).state).toBe('auto_ready');
    await setRouteAudience(tdb.pool, 'extension', 'everyone');
    await clear();

    const stopped = await permitted();
    world.killed = true;
    expect((await redeem(stopped.a, stopped.p)).json()).toEqual({ refused: 'kill_switch' });
    world.killed = false;
    expect((await head(stopped.id)).state).toBe('auto_ready');
    await clear();

    // The withdrawal holds the approval row while the browser redeems on another connection.
    const raced = await permitted();
    let locked: () => void = () => undefined;
    const holds = new Promise<void>((resolve) => (locked = resolve));
    const withdrawn = data.withUserTx(A, async (tx) => {
      await createSendApprovalService().withdraw(tx, A, 'web');
      locked();
      await new Promise((r) => setTimeout(r, 200));
    });
    await holds;
    expect((await redeem(raced.a, raced.p)).statusCode).toBe(403);
    await withdrawn;
    expect(await reasons(raced.a)).toEqual(['permit_revoked']);
    await clear();
    await grant();

    // And without the revocation, the approval itself is read again.
    const taken = await permitted();
    await q("UPDATE send_approvals SET status = 'withdrawn', withdrawn_at = now()", []);
    expect((await redeem(taken.a, taken.p)).json()).toEqual({ refused: 'approval_not_covered' });
    expect(await head(taken.id)).toEqual({ state: 'awaiting_review', lane: 'one_tap' });
    expect(
      await q(
        "SELECT 1 FROM application_events WHERE event = 'start_submit' AND application_id = ANY($1)",
        [[closed.id, stopped.id, raced.id, taken.id]],
      ),
    ).toEqual([]);
  });

  it('T-957 AC 5: asking for work never ends an attempt that is being told to send', async () => {
    const { id, a, p } = await permitted();
    const send = async () => redeem(a, p);
    const [go, asked] = await inOrder(tdb.pool, id, send, next);
    expect([go.json(), asked]).toEqual([{ go: true }, { idle: 'nothing_waiting' }]);
    expect(await report(a, 'submitted')).toBe(200);
    expect((await head(id)).state).toBe('submitted');
  });

  it('T-957 AC 3: an attempt that asking for work has ended gets no go', async () => {
    const { id, a, p } = await permitted();
    const send = async () => redeem(a, p);
    const [asked, refused] = await inOrder(tdb.pool, id, next, send);
    expect([asked.attempt?.applicationId, refused.statusCode]).toEqual([id, 403]);
    expect(await reasons(a)).toEqual(['attempt_not_live']);
    expect((await head(id)).state).toBe('auto_ready');
  });

  it('T-957 AC 7: a page the browser may not send goes to one click with its reason', async () => {
    const cases: [Partial<ExtensionPageFacts>, string][] = [
      [{ signedIn: true }, 'account_signed_in'],
      [{ checkClass: 'interactive' }, 'interactive_check'],
      [{ checkClass: 'passive' }, 'passive_check_closed'],
      [{ issueKinds: ['required_empty'] }, 'page_not_ready'],
      [{ url: 'https://jobs.lever.co/acme/jobs/123' }, 'page_changed'],
    ];
    for (const [page, reason] of cases) {
      const id = await waiting();
      const a = await claim();
      expect(await permit(a, page)).toEqual({ refused: reason });
      expect(await reasons(a)).toEqual([reason]);
      expect(await head(id)).toEqual({ state: 'awaiting_review', lane: 'one_tap' });
    }
    // The facts are read again at the redemption.
    const s = await permitted();
    expect((await redeem(s.a, s.p, { checkClass: 'interactive' })).json()).toEqual({
      refused: 'interactive_check',
    });
    // An invisible check passes only where the system's own switch says so (ADR-0034).
    await setRouteAudience(tdb.pool, 'extension', 'everyone', true);
    await waiting();
    const p = await permit(await claim(), { checkClass: 'passive', issueKinds: ['page_error'] });
    expect(p).toHaveProperty('permit');
  });

  it('T-957 AC 5: an unconfirmed send goes to the person with one sentence and is never sent again', async () => {
    for (const [outcome, item] of [
      ['unclear', 'outcome_unknown'],
      ['not_clicked', 'send_not_clicked'],
      ['site_rejected', 'send_rejected'],
      // Last: a check on the board holds automatic sends to it back for a month (T-310).
      ['challenge', 'submit_interrupted'],
    ] as const) {
      const { id, a } = await sending();
      expect(await report(a, outcome)).toBe(200);
      expect(await head(id)).toMatchObject({ state: 'needs_you' });
      expect(await items(id)).toEqual([item]);
      expect(await next()).toEqual({ idle: 'nothing_waiting' });
    }
  });

  it('a report of a send nobody allowed is on record, believed by nobody, and ends the automatic lane', async () => {
    const id = await waiting();
    const a = await claim();
    expect(await report(a, 'submitted')).toBe(200);
    expect(await head(id)).toEqual({ state: 'awaiting_review', lane: 'one_tap' });
    expect(
      await q(
        "SELECT 1 FROM audit_events WHERE action = 'application.submit.anomaly' AND target_id = $1",
        [id],
      ),
    ).toHaveLength(1);
  });
});
