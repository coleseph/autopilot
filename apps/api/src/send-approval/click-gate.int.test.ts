/**
 * T-955 AC 1, AC 5 and review conditions 1, 2 and 7 at the click gate, against real Postgres 16: the Auto
 * runner's `submit-intent` step reads the person's approval under its row lock in the transaction that records
 * the intent. Own file and database, so the lane policy's daily count is not shared with the T-409 tests.
 */
/* eslint-disable max-lines -- one Postgres fixture and one setup shared by every click-gate case; a split would copy it */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { greenhouse } from '@autopilot/ats-adapters';
import { type FormSchema } from '@autopilot/ats-core';
import { UserKey } from '@autopilot/crypto';
import {
  applyTransition,
  issueAttempt,
  newAttemptToken,
  recordFormSchema,
  saveApplicationAnswer,
  writeGrant,
  writeWithdraw,
  type DataAccess,
  type DataAccessHandle,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { installTestTracer } from '@autopilot/observability/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { confirmTermsForTest } from '../../test/terms';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createAutoAttemptService } from '../auto-attempt/service';
import { createSendApprovalService } from './service';
import { SEND_APPROVAL_VERSION, type SendScope } from '@autopilot/contracts';

const A = randomUUID();
const B = randomUUID();
const JOB_URL = 'https://boards.greenhouse.io/acme/jobs/123';
const HOST = 'boards.greenhouse.io';

const SCHEMA: FormSchema = {
  version: 1,
  ats: 'greenhouse',
  source: 'api',
  fields: [
    {
      key: 'email',
      signature: 'gh:email',
      label: 'Email',
      family: 'text',
      answerType: 'email',
      options: [],
      required: true,
      section: 'standard',
      sensitivity: 'S1',
      knownIntent: 'email',
    },
  ],
};

describe.skipIf(DATABASE_URL === undefined)(
  'T-955 send approval at the click (real Postgres)',
  () => {
    let tdb: TestDatabase;
    let data: DataAccess;
    // The form-schema write is the application runner's (a worker scope), never the API login's.
    let worker: DataAccessHandle;
    let app: FastifyInstance;
    let jobId = '';
    let profileId = '';
    let matchId = '';
    const state = { killed: false, killThrows: false, available: true };
    const key = new UserKey(A, 1, randomBytes(32));
    /** Every user id the service asked the key store (so KMS) for. */
    const keyCalls: string[] = [];

    const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
      (await tdb.pool.query<T>(sql, args)).rows;

    /** An application walked to auto_ready through the state machine, plus an issued attempt. */
    const setup = async (user = A) => {
      // One job per application: an earlier send to the same job would make this one a duplicate (D12).
      const ownJob =
        (
          await q<{ id: string }>(
            `INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags, form_schema_id)
           SELECT title, company_id, board_id, $1, canonical_url, terms_flags, form_schema_id FROM jobs WHERE id = $2
           RETURNING id`,
            [`ext-${randomUUID()}`, jobId],
          )
        )[0]?.id ?? '';
      const appId =
        (
          await q<{ id: string }>(
            "INSERT INTO applications (user_id, state, lane, ats, job_id, profile_id, match_id) VALUES ($1, 'queued', 'auto', 'greenhouse', $2, $3, $4) RETURNING id",
            [user, ownJob, profileId, matchId],
          )
        )[0]?.id ?? '';
      await data.withUserTx(user, async (tx) => {
        for (const event of ['start_draft', 'draft_ready', 'route_to_lane'] as const) {
          await applyTransition(tx, {
            applicationId: appId,
            event,
            actor: 'system',
            trace: testTraceOrigin(),
          });
        }
        await saveApplicationAnswer(tx, {
          trace: testTraceOrigin(),
          userId: user,
          applicationId: appId,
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
      // The draft passed the provenance validator: it cites a fact that has not changed since (T-955 D12).
      const fact = (
        await q<{ id: string }>(
          "INSERT INTO experience_facts (user_id, text) VALUES ($1, 'Built things') RETURNING id",
          [user],
        )
      )[0]?.id;
      await q(
        "INSERT INTO application_drafts (user_id, application_id, resume, cited_fact_ids) VALUES ($1, $2, '{}'::jsonb, ARRAY[$3]::uuid[])",
        [user, appId, fact],
      );
      const token = newAttemptToken(user);
      await worker.withSystemTx(
        { scope: 'workflow_step', userId: user, reason: 'test', trace: testTraceOrigin() },
        (tx) => issueAttempt(tx, { userId: user, applicationId: appId, targetHost: HOST, token }),
      );
      return { appId, token: token.token, attemptId: token.attemptId };
    };

    /** The person's one approval (T-955): the profile, five a day, fit 50 or more, contact answers only. */
    const scope = (over: Partial<SendScope> = {}): SendScope => ({
      profileIds: [profileId],
      dailyLimit: 5,
      minFit: 50,
      excludedCompanyIds: [],
      answerGroups: ['contact'],
      ...over,
    });
    const grant = (over: Partial<SendScope> = {}, version = SEND_APPROVAL_VERSION) =>
      data.withUserTx(A, (tx) =>
        writeGrant(tx, A, {
          approvalId: randomUUID(),
          textVersion: version,
          scope: scope(over),
          client: 'web',
          at: new Date(),
        }),
      );
    const withdraw = () => data.withUserTx(A, (tx) => writeWithdraw(tx, A, new Date()));

    const post = (path: string, token: string | null, body: object = {}) =>
      app.inject({
        method: 'POST',
        url: `/v1/internal/auto-attempt/${path}`,
        headers: token === null ? {} : { authorization: `Attempt ${token}` },
        // The click request names the kind of check on the page (T-1022); these pages have none.
        payload:
          path === 'submit-intent' && Object.keys(body).length === 0
            ? { checkClass: 'none' }
            : body,
      });
    const stateOf = async (id: string) =>
      (await q<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))[0]?.state;
    const attemptState = async (id: string) =>
      (await q<{ state: string }>('SELECT state FROM auto_attempts WHERE id = $1', [id]))[0]?.state;

    beforeAll(async () => {
      tdb = await createTestDatabase();
      // T-956: without a confirmed reading of the site's terms every send is one click.
      await confirmTermsForTest(tdb, 'greenhouse');
      const url = new URL(DATABASE_URL ?? '');
      url.pathname = `/${tdb.name}`;
      data = await loginDataAccess(tdb, 'app');
      worker = await loginDataAccess(tdb, 'worker');
      for (const [id, n] of [
        [A, 'a'],
        [B, 'b'],
      ] as const) {
        await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
          id,
          `w_${n}`,
          `${n}@x.test`,
        ]);
        // T-998: the gate refuses every automatic send until the person has said who they work for now.
        await q("INSERT INTO employer_answers (user_id, kind) VALUES ($1, 'none')", [id]);
      }
      await q(
        "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ('email', 1, 'email', 'safe', 'S2', 'email')",
      );
      const company = (
        await q<{ id: string }>(
          "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
        )
      )[0]?.id;
      const board = (
        await q<{ id: string }>(
          "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, 'greenhouse', 'acme', 'import') RETURNING id",
          [company],
        )
      )[0]?.id;
      jobId =
        (
          await q<{ id: string }>(
            "INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags) VALUES ('Engineer', $1, $2, '123', $3, $4::jsonb) RETURNING id",
            [company, board, JOB_URL, JSON.stringify(TEST_TERMS_FLAGS)],
          )
        )[0]?.id ?? '';
      await worker.withSystemTx(
        { scope: 'application_runner', userId: A, reason: 'test', trace: testTraceOrigin() },
        (tx) =>
          recordFormSchema(tx, {
            jobId,
            ats: 'greenhouse',
            signature: 'form:test',
            source: 'api',
            schema: SCHEMA,
          }),
      );
      profileId =
        (
          await q<{ id: string }>(
            "INSERT INTO profiles (user_id, name, is_default, autonomy, daily_cap, weekly_cap, fit_threshold) VALUES ($1, 'main', true, 'auto', 5, 25, 50) RETURNING id",
            [A],
          )
        )[0]?.id ?? '';
      matchId =
        (
          await q<{ id: string }>(
            "INSERT INTO matches (user_id, profile_id, job_id, score, lane, policy_version, status) VALUES ($1, $2, $3, 90, 'auto', 'lane-v1', 'new') RETURNING id",
            [A, profileId, jobId],
          )
        )[0]?.id ?? '';

      await grant();
      const db: Database = {
        withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
        ping: () => Promise.resolve(),
      };
      const autoAttempt = createAutoAttemptService({
        db,
        keys: {
          get: (userId) => {
            keyCalls.push(userId);
            return Promise.resolve(key);
          },
        },
        adapters: [greenhouse],
        readFile: () => Promise.resolve(null),
        // The live target reads the T-959 route; `auto_runner` gates loopback fixtures only.
        autoAvailable: () => Promise.reject(new Error('a live target never reads auto_runner')),
        sendRouteAllows: () => Promise.resolve({ allowed: state.available, passiveChecks: false }),
        autoKilled: () =>
          state.killThrows ? Promise.reject(new Error('db down')) : Promise.resolve(state.killed),
      });
      installTestTracer();
      app = await buildApp(
        testDeps({ db, autoAttempt, sendApproval: createSendApprovalService() }),
      );
    });

    afterAll(async () => {
      await app.close();
      await data.close();
      await worker.close();
      await tdb.drop();
    });

    describe('the send approval at the click (T-955 AC 1, conditions 1, 2 and 7)', () => {
      const otherProfile = async () =>
        (
          await q<{ id: string }>(
            'INSERT INTO profiles (user_id, name) VALUES ($1, $2) RETURNING id',
            [A, `other-${randomUUID()}`],
          )
        )[0]?.id ?? '';
      const click = async () => {
        const { appId, token } = await setup();
        await post('bundle', token);
        const res = await post('submit-intent', token);
        return { appId, body: res.json<{ allowed: boolean; reason?: string }>() };
      };

      it('T-955 AC 1: sends under the approval, and the start_submit event carries its id (D2)', async () => {
        await grant();
        const id = (
          await q<{ approval_id: string }>(
            'SELECT approval_id FROM send_approvals WHERE user_id = $1',
            [A],
          )
        )[0]?.approval_id;
        const { appId, body } = await click();
        expect(body).toEqual({ allowed: true, policyVersion: 'lane-v2' });
        const ev = await q<{ approval_id: string | null }>(
          "SELECT approval_id FROM application_events WHERE application_id = $1 AND event = 'start_submit'",
          [appId],
        );
        expect(ev).toEqual([{ approval_id: id }]);
      });

      it('T-998 AC 1: with an approval in force, the click is refused until the person has said who they work for now', async () => {
        await grant();
        await q('DELETE FROM employer_answers WHERE user_id = $1', [A]);
        // Not read as "no": the approval alone does not let the send through.
        expect((await click()).body).toEqual({ allowed: false, reason: 'approval_not_covered' });
        // The answer is the only thing missing: the other tests here send under the same approval.
        await q("INSERT INTO employer_answers (user_id, kind) VALUES ($1, 'none')", [A]);
      });

      it('T-998 AC 1: the click is refused for the employer the person chose never to apply to', async () => {
        await grant();
        await q(
          "INSERT INTO employer_answers (user_id, kind, answer, employer_name, name_key) VALUES ($1, 'employer', 'never', 'Acme', 'acme')",
          [A],
        );
        expect((await click()).body).toEqual({ allowed: false, reason: 'approval_not_covered' });
        await q("DELETE FROM employer_answers WHERE user_id = $1 AND kind = 'employer'", [A]);
      });

      it('T-955 AC 1: refuses with approval_not_covered when withdrawn, and the send goes to review (T-956)', async () => {
        await grant();
        const { appId, token, attemptId } = await setup();
        await post('bundle', token);
        await withdraw();
        const res = await post('submit-intent', token);
        expect(res.json()).toEqual({ allowed: false, reason: 'approval_not_covered' });
        expect(await stateOf(appId)).toBe('awaiting_review');
        expect(await attemptState(attemptId)).toBe('bundle_served');
      });

      it('T-955 AC 1: refuses when the person never approved, and sends again once they do', async () => {
        await q('DELETE FROM send_approvals WHERE user_id = $1', [A]);
        expect((await click()).body).toEqual({ allowed: false, reason: 'approval_not_covered' });
        await grant();
        expect((await click()).body.allowed).toBe(true);
      });

      it('refuses a profile, a group or a fit the approval does not cover', async () => {
        await grant({ profileIds: [await otherProfile()] });
        expect((await click()).body.reason).toBe('approval_not_covered');
        await grant({ answerGroups: ['history'] });
        expect((await click()).body.reason).toBe('approval_not_covered');
        await grant({ minFit: 95 });
        expect((await click()).body.reason).toBe('approval_not_covered');
      });

      it('T-955 AC 5: refuses a draft whose cited fact changed after it passed provenance', async () => {
        await grant();
        const { appId, token } = await setup();
        await post('bundle', token);
        await q(
          "UPDATE experience_facts SET text = 'Changed later', updated_at = now() + interval '1 minute' WHERE user_id = $1",
          [A],
        );
        expect((await post('submit-intent', token)).json()).toEqual({
          allowed: false,
          reason: 'approval_not_covered',
        });
        expect(await stateOf(appId)).toBe('awaiting_review');
      });

      it('T-955 AC 4: a certification question is never covered, whatever the approval ticks', async () => {
        await grant({ answerGroups: ['contact', 'history', 'eligibility', 'self_id', 'consents'] });
        const { appId, token } = await setup();
        await post('bundle', token);
        await data.withUserTx(A, (tx) =>
          saveApplicationAnswer(tx, {
            trace: testTraceOrigin(),
            userId: A,
            applicationId: appId,
            fieldSignature: 'gh:ai_use',
            intentKey: 'ai_use_attestation',
            decision: 'stored',
            status: 'ready',
            answerRef: 'account:ai_use',
            value: null,
            factIds: [],
            validatorReport: { source: 'account' },
            promptVersion: null,
          }),
        );
        expect((await post('submit-intent', token)).json()).toEqual({
          allowed: false,
          reason: 'approval_not_covered',
        });
        expect(await stateOf(appId)).toBe('awaiting_review');
      });

      it('T-955 AC 4: a form field with no saved answer row is never covered, so a certification with no row cannot slip through', async () => {
        await grant({ answerGroups: ['contact', 'history', 'eligibility', 'self_id', 'consents'] });
        const { appId, token } = await setup();
        await post('bundle', token);
        const job =
          (await q<{ job_id: string }>('SELECT job_id FROM applications WHERE id = $1', [appId]))[0]
            ?.job_id ?? '';
        const extra: FormSchema = {
          ...SCHEMA,
          fields: [
            ...SCHEMA.fields,
            {
              key: 'certify',
              signature: 'gh:certify',
              label: 'I certify this application is true',
              family: 'boolean',
              answerType: 'yes_no',
              options: [],
              required: true,
              section: 'standard',
              sensitivity: 'S1',
            },
          ],
        };
        await worker.withSystemTx(
          { scope: 'application_runner', userId: A, reason: 'test', trace: testTraceOrigin() },
          (tx) =>
            recordFormSchema(tx, {
              jobId: job,
              ats: 'greenhouse',
              signature: 'form:with-certify',
              source: 'api',
              schema: extra,
            }),
        );
        expect((await post('submit-intent', token)).json()).toEqual({
          allowed: false,
          reason: 'approval_not_covered',
        });
        expect(await stateOf(appId)).toBe('awaiting_review');
      });

      it('T-955 AC 4: a form whose fields cannot be read is not covered', async () => {
        await grant();
        const { appId, token } = await setup();
        await post('bundle', token);
        const job =
          (await q<{ job_id: string }>('SELECT job_id FROM applications WHERE id = $1', [appId]))[0]
            ?.job_id ?? '';
        // A form whose field list cannot be read, on a schema row of its own (the others are shared).
        const bad = (
          await q<{ id: string }>(
            `INSERT INTO form_schemas (ats, signature, schema, source, version)
             VALUES ('greenhouse', 'form:unreadable', '{"fields": "nope"}'::jsonb, 'api', 1) RETURNING id`,
          )
        )[0]?.id;
        await q('UPDATE jobs SET form_schema_id = $1 WHERE id = $2', [bad, job]);
        expect((await post('submit-intent', token)).json()).toEqual({
          allowed: false,
          reason: 'approval_not_covered',
        });
      });

      it('T-821 AC 4: nothing is sent while the crawl has not read the form of the listing now stored, and the #781 rule still holds', async () => {
        await grant();
        const refused = { allowed: false, reason: 'approval_not_covered' };
        // One application per case: since T-956 a refused send goes to the person's review at once.
        const served = async () => {
          const { appId, token } = await setup();
          await post('bundle', token);
          const job =
            (
              await q<{ job_id: string }>('SELECT job_id FROM applications WHERE id = $1', [appId])
            )[0]?.job_id ?? '';
          return { appId, token, job };
        };
        const row = (job: string, reason: string, state: string) =>
          q(
            `INSERT INTO posting_detail_queue (job_id, board_id, crawl_lane, host_key, detail_ref,
                                               listing_hash, reason, state, priority, queued_at, claim_at, lease_seq)
             SELECT j.id, j.board_id, 'ats_feed', 'boards-api.greenhouse.io', '{"v":1,"slug":"a","id":"1"}',
                    'h', $2, $3, 1, now(), now(), nextval('posting_detail_lease_seq')
               FROM jobs j WHERE j.id = $1
             ON CONFLICT (job_id) DO UPDATE SET reason = EXCLUDED.reason, state = EXCLUDED.state`,
            [job, reason, state],
          );
        // Still being read (new or changed), given up, or answered 404: the stored form is not used.
        for (const [reason, state] of [
          ['new', 'waiting'],
          ['changed', 'waiting'],
          ['changed', 'given_up'],
          ['new', 'gone'],
        ] as const) {
          const { appId, token, job } = await served();
          await row(job, reason, state);
          expect((await post('submit-intent', token)).json()).toEqual(refused);
          expect(await stateOf(appId)).toBe('awaiting_review');
        }
        // #781: a job with no form stored is still one unmapped field, which nothing covers.
        const none = await served();
        await q('UPDATE jobs SET form_schema_id = NULL WHERE id = $1', [none.job]);
        expect((await post('submit-intent', none.token)).json()).toEqual(refused);
        expect(await stateOf(none.appId)).toBe('awaiting_review');
        // A sweep of a form that was read before blocks nothing.
        const swept = await served();
        await row(swept.job, 'sweep', 'waiting');
        expect(
          (await post('submit-intent', swept.token)).json<{ allowed: boolean }>().allowed,
        ).toBe(true);
      });

      it('T-955 AC 2: a withdrawal reports the send already past its click and queues the step for the rest (D9, D10, condition 7)', async () => {
        await grant();
        const past = await click();
        expect(past.body.allowed).toBe(true);
        expect(await stateOf(past.appId)).toBe('submitting');
        // A second send holds a bundle, and the permit's click comes after the withdrawal.
        const late = await setup();
        await post('bundle', late.token);
        const res = await app.inject({
          method: 'DELETE',
          url: '/v1/send-approval',
          headers: { 'x-test-user': A, 'x-csrf-token': 'csrf-1' },
        });
        expect(res.statusCode, res.body).toBe(200);
        expect(res.json<{ alreadySending: number }>().alreadySending).toBe(1);
        const rows = await q<{ topic: string; status: string }>(
          "SELECT topic, status FROM outbox WHERE user_id = $1 AND topic = 'send_approval.withdrawn'",
          [A],
        );
        expect(rows).toEqual([{ topic: 'send_approval.withdrawn', status: 'pending' }]);
        // The click that comes after the withdrawal is refused; the one before it stays submitting.
        expect((await post('submit-intent', late.token)).json()).toEqual({
          allowed: false,
          reason: 'approval_not_covered',
        });
        expect(await stateOf(late.appId)).toBe('awaiting_review');
        expect(await stateOf(past.appId)).toBe('submitting');
      });

      it('lets exactly one of two concurrent sends through at limit minus one (condition 2)', async () => {
        const used = Number(
          (
            await q<{ n: string }>(
              "SELECT count(*) AS n FROM application_events WHERE event = 'start_submit' AND approval_id IS NOT NULL AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC')",
            )
          )[0]?.n ?? 0,
        );
        await grant({ dailyLimit: used + 1 });
        const one = await setup();
        const two = await setup();
        await post('bundle', one.token);
        await post('bundle', two.token);
        const [r1, r2] = await Promise.all([
          post('submit-intent', one.token),
          post('submit-intent', two.token),
        ]);
        const allowed = [r1, r2].filter((r) => r.json<{ allowed: boolean }>().allowed);
        expect(allowed).toHaveLength(1);
      });
    });
  },
);
