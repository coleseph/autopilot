/**
 * T-969 part 4 on real Postgres, through the API's own login: a person sends their own application to an
 * employer in the app with one press, reads the receipt, and takes it back. A press that is refused leaves
 * the application in review with nothing sent.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { AppError } from '@autopilot/contracts';
import { normalizeCompanyName } from '@autopilot/core';
import { LocalKms, SharedCopyKeyService, UserKey, UserKeyring } from '@autopilot/crypto';
import {
  createWrappedKeyStore,
  employerFormSave,
  employerJobCreate,
  employerJobPublish,
  employerJobUpdate,
  saveApplicationAnswer,
  setDeployEnv,
  withEmployerTx,
  type DataAccessHandle,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  listEmployerJobForTest,
  loginDataAccess,
  loginDatabase,
  seedInAppReviewForTest,
  seedListingOrgForTest,
  type SeededReview,
  type TestDatabase,
} from '@autopilot/db/testing';
import { compileNativeForm, type NativeFormDraft } from '@autopilot/intents';
import { currentOrigin } from '@autopilot/observability';
import { originIt } from '@autopilot/observability/testing';
import { sharedWriter } from '@autopilot/sending';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { sharedCopyKms, withSubject } from '../routing/subject';
import { createInAppSendService } from './in-app';
import type { InAppSendRequest } from './in-app-types';
import { createApplicationsService } from './service';

const it = originIt(vitestIt);
const TRACE = 'c'.repeat(32);
const FORM: NativeFormDraft = {
  libraryVersion: 1,
  questions: ['email', 'accuracy_attestation'].map((intent) => ({
    kind: 'library',
    id: intent.replaceAll('_', '-'),
    intent,
    required: true,
  })),
  selfId: false,
};

describe.skipIf(DATABASE_URL === undefined)('T-969 a person sends in the app', () => {
  let tdb: TestDatabase;
  let data: DataAccessHandle;
  let job = '';
  let formVersionId = '';
  let org = '';
  const compiled = compileNativeForm(FORM);
  const stored = new Map<string, Uint8Array>();
  const svc = createApplicationsService(undefined, {
    db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
    keys: { get: (id) => Promise.resolve(new UserKey(id, 1, randomBytes(32))) },
  });
  let send: (who: SeededReview, over?: Partial<InAppSendRequest>) => Promise<{ sentAt: string }>;

  const as = <T>(who: SeededReview, fn: (tx: never) => Promise<T>): Promise<T> =>
    data.withUserTx(who.user, (tx) => fn(tx as never));
  const codeOf = async (p: Promise<unknown>): Promise<string> => {
    try {
      await p;
      return 'done';
    } catch (e) {
      if (e instanceof AppError) return e.details?.[0]?.code ?? e.code;
      throw e;
    }
  };
  const q = async <T>(text: string, args: unknown[]): Promise<T[]> =>
    (await tdb.pool.query(text, args)).rows as T[];
  const factsOf = async (who: SeededReview) =>
    (
      await q<Record<string, unknown>>(
        `SELECT state, EXISTS (SELECT 1 FROM application_snapshots s WHERE s.application_id = a.id) AS sent,
                (SELECT count(*)::int FROM application_receipts WHERE application_id = a.id) AS receipts,
                (SELECT count(*)::int FROM application_events WHERE application_id = a.id AND event = 'approve') AS approvals
           FROM applications a WHERE id = $1`,
        [who.application],
      )
    )[0];
  const UNSENT = { state: 'awaiting_review', sent: false, receipts: 0, approvals: 0 };

  /** Both answers as the answer step and the person leave them. */
  const answer = async (who: SeededReview, intents = ['email', 'accuracy_attestation']) => {
    for (const f of compiled.schema.fields.filter((x) => intents.includes(x.knownIntent ?? '')))
      await data.withUserTx(who.user, (tx) =>
        saveApplicationAnswer(tx, {
          trace: currentOrigin(),
          userId: who.user,
          applicationId: who.application,
          fieldSignature: f.signature,
          intentKey: f.knownIntent ?? null,
          decision: 'stored',
          status: 'ready',
          answerRef: f.knownIntent === 'email' ? 'account:email' : null,
          value: f.knownIntent === 'email' ? null : 'Yes',
          factIds: [],
          validatorReport: { source: f.knownIntent === 'email' ? 'account' : 'needs_you' },
          promptVersion: null,
        }),
      );
  };
  const inReview = async (): Promise<SeededReview> => {
    const who = await seedInAppReviewForTest(tdb.pool, job);
    await answer(who);
    return who;
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app', { max: 4 });
    await setDeployEnv(tdb.pool, 'prod');
    const seeded = await seedListingOrgForTest(tdb.pool, 'Acme');
    org = seeded.org;
    const employer = await loginDatabase(tdb, 'employer');
    const made = await withEmployerTx(
      employer,
      { employerUserId: seeded.user, orgId: org },
      async (tx) => {
        const j = await employerJobCreate(
          tx,
          { orgId: org, createdBy: seeded.user, title: 'Backend engineer' },
          TRACE,
        );
        if (j === 'too_many_drafts') throw new Error(j);
        await employerJobUpdate(
          tx,
          j.id,
          {
            description: 'Build and run our payments service with a small team.',
            remotePolicy: 'remote',
            remoteCountries: ['US'],
            pay: { min: 120_000, max: 150_000, currency: 'USD', period: 'year' },
          },
          TRACE,
        );
        await employerFormSave(
          tx,
          { orgId: org, jobId: j.id, updatedBy: seeded.user, draft: FORM },
          TRACE,
        );
        const done = await employerJobPublish(tx, { jobId: j.id, ...compiled }, TRACE);
        if (done.kind !== 'published') throw new Error(done.kind);
        return j.id;
      },
    );
    job = await listEmployerJobForTest(tdb.pool, {
      employerJobId: made,
      title: 'Backend engineer',
      schema: compiled.schema,
      formHash: compiled.contentHash,
    });
    formVersionId =
      (
        await q<{ id: string }>(
          'SELECT live_form_version_id AS id FROM employer_jobs WHERE id = $1',
          [made],
        )
      )[0]?.id ?? '';
    const kms = new LocalKms();
    const keys = new UserKeyring({
      kms,
      wrappingKeyId: kms.createKey(),
      store: createWrappedKeyStore(data),
    });
    const service = createInAppSendService({
      data,
      keys: {
        get: async (user) => {
          await keys.provision(user);
          return keys.get(user);
        },
      },
      copyKeys: new SharedCopyKeyService(sharedCopyKms(kms), kms.createKey()),
      store: sharedWriter((key, sealed) => {
        stored.set(key, sealed);
        return Promise.resolve();
      }),
      deployment: { env: 'prod', isProd: true, reasons: [] },
      logger: { info: () => undefined, warn: () => undefined },
    });
    send = (who, over = {}) =>
      withSubject(who.user, () =>
        service.send(who.user, who.application, {
          clientKey: randomUUID(),
          draftVersion: 1,
          formVersionId,
          ...over,
        }),
      );
  }, 60_000);
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-969: one press approves and sends, and the same press again answers the same', async () => {
    const who = await inReview();
    const clientKey = randomUUID();
    const first = await send(who, { clientKey });
    expect(await send(who, { clientKey })).toEqual(first);
    expect(await factsOf(who)).toEqual({
      state: 'submitted',
      sent: true,
      receipts: 1,
      approvals: 1,
    });
    expect(await codeOf(send(who))).toBe('submitted');
    const events = await q<{ event: string; actor: string }>(
      `SELECT event, actor FROM application_events WHERE application_id = $1 AND event <> 'test_seed' ORDER BY id`,
      [who.application],
    );
    expect(events.map((e) => e.event)).toEqual(['approve', 'start_submit', 'submit_succeeded']);
    expect(new Set(events.map((e) => e.actor))).toEqual(new Set([`user:${who.user}`]));
  });

  it('T-969: two presses at once send once', async () => {
    const who = await inReview();
    const clientKey = randomUUID();
    const both = await Promise.all([send(who, { clientKey }), send(who, { clientKey })]);
    expect(both[0]).toEqual(both[1]);
    expect(await factsOf(who)).toMatchObject({ receipts: 1, approvals: 1 });
  });

  it('T-998 AC 9: a job at the excluded employer is sent only after the person confirms it', async () => {
    const who = await inReview();
    await q(
      `WITH c AS (INSERT INTO companies (name, normalized_name) VALUES ('Acme', $2) RETURNING id)
       UPDATE jobs SET company_id = c.id FROM c
        WHERE jobs.id = (SELECT job_id FROM applications WHERE id = $1)`,
      [who.application, normalizeCompanyName('Acme')],
    );
    await q(
      `INSERT INTO employer_answers (user_id, kind, answer, employer_name, name_key)
       VALUES ($1, 'employer', 'never', 'Acme', $2)`,
      [who.user, normalizeCompanyName('Acme')],
    );
    expect(await codeOf(send(who))).toBe('employer_confirm_needed');
    expect(await factsOf(who)).toEqual(UNSENT);
    await send(who, { confirmEmployer: true });
    expect(await factsOf(who)).toMatchObject({ state: 'submitted', receipts: 1 });
  });

  it('T-969: a press for another draft or another form sends nothing and stays in review', async () => {
    const who = await inReview();
    expect(await codeOf(send(who, { draftVersion: 2 }))).toBe('draft_changed');
    expect(await codeOf(send(who, { formVersionId: randomUUID() }))).toBe('form_changed');
    expect(await factsOf(who)).toEqual(UNSENT);
  });

  it('T-969: a certifying question the person has not answered refuses the press', async () => {
    const who = await seedInAppReviewForTest(tdb.pool, job);
    await answer(who, ['email']);
    expect(await codeOf(send(who))).toBe('answers_missing');
    expect(await factsOf(who)).toEqual(UNSENT);
  });

  it('T-969: a company that is not verified gets nothing', async () => {
    const who = await inReview();
    const set = (s: string) =>
      q('UPDATE employer_orgs SET verification_status = $2 WHERE id = $1', [org, s]);
    await set('lapsed');
    try {
      expect(await codeOf(send(who))).toBe('org_not_verified');
      const view = await svc.openReview(who.user, who.application);
      expect(view?.inApp).toMatchObject({ takingApplications: false });
    } finally {
      await set('verified');
    }
    expect(await factsOf(who)).toEqual(UNSENT);
  });

  it('T-969: the review names the form and shows its certifying statement, and Approve refuses', async () => {
    const who = await inReview();
    const view = await svc.openReview(who.user, who.application);
    const statement = compiled.schema.fields.find((f) => f.knownIntent === 'accuracy_attestation');
    expect(view?.inApp).toEqual({
      formVersionId,
      takingApplications: true,
      certifications: [statement?.label],
    });
    const input = { clientKey: randomUUID(), draftVersion: 1 };
    expect(
      await codeOf(as(who, (tx) => svc.reviewApprove(tx, who.user, who.application, input))),
    ).toBe('send_in_app');
    expect(await factsOf(who)).toEqual(UNSENT);
  });

  it('T-969: the press for the runner and "I sent it myself" refuse a job in the app, before and after Send', async () => {
    const who = await inReview();
    const key = new UserKey(who.user, 1, randomBytes(32));
    const outside = createApplicationsService({
      adapters: [],
      allowFixtureHosts: false,
      selfSent: { db: data, keys: { get: () => Promise.resolve(key) } },
    });
    const press = {
      clientKey: randomUUID(),
      draftVersion: 1,
      viewHash: '0'.repeat(64),
      statements: [],
      client: 'web' as const,
    };
    const both = async () => [
      await codeOf(as(who, (tx) => outside.sendPress(tx, who.user, who.application, press))),
      await codeOf(outside.markSent(who.user, who.application)),
    ];
    expect(await both()).toEqual(['send_in_app', 'send_in_app']);
    expect(await factsOf(who)).toEqual(UNSENT);
    await send(who);
    expect(await both()).toEqual(['send_in_app', 'send_in_app']);
  });

  it('T-969 AC 4: the receipt says what was sent, and a withdrawal closes it for good', async () => {
    const who = await inReview();
    const read = () => as(who, (tx) => svc.receipt(tx, who.user, who.application));
    const withdraw = () => as(who, (tx) => svc.withdraw(tx, who.user, who.application));
    expect(await read()).toBeNull();
    expect(await codeOf(withdraw())).toBe('not_in_app');
    const { sentAt } = await send(who);
    const receipt = await read();
    expect(receipt).toMatchObject({
      orgName: 'Acme',
      jobTitle: 'Backend engineer',
      sentAt,
      sentBy: 'you',
      openedOn: [],
      withdrawnAt: null,
    });
    expect(JSON.stringify(receipt)).not.toContain(`${who.user}@c.test`);
    const detail = await as(who, (tx) => svc.detail(tx, who.user, who.application));
    expect(detail?.hasReceipt).toBe(true);
    const first = await withdraw();
    expect(first.state).toBe('withdrawn');
    expect(await withdraw()).toEqual(first);
    expect((await read())?.withdrawnAt).toBe(first.withdrawnAt);
    expect(
      await q(
        `SELECT s.share_state FROM application_receipts r JOIN shared_applications s ON s.id = r.copy_id WHERE r.application_id = $1`,
        [who.application],
      ),
    ).toEqual([{ share_state: 'withdrawn' }]);
  });

  it('T-969: another person sees no receipt and cannot take the application back', async () => {
    const who = await inReview();
    await send(who);
    const other = await inReview();
    const mine = { user: other.user, application: who.application };
    expect(await as(mine, (tx) => svc.receipt(tx, mine.user, mine.application))).toBeNull();
    expect(await codeOf(as(mine, (tx) => svc.withdraw(tx, mine.user, mine.application)))).toBe(
      'not_found',
    );
    expect(await codeOf(send(mine))).not.toBe('done');
    expect(await factsOf(who)).toMatchObject({ state: 'submitted' });
  });
});
