/**
 * T-504 end to end on Postgres with an in-memory Google: consent (AC 1, S3, AC 4), push intake
 * (S1), dry-run and live triage (TM-INB-03, TM-INB-05), undo, disconnect with revoke and purge
 * (AC 3), and the no-body test across every sink (AC 2, S2, TM-INB-02).
 */
import { originIt } from '@autopilot/observability/testing';
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import { randomUUID } from 'node:crypto';
import { CredentialCipher, LocalKms } from '@autopilot/crypto';
import {
  claimOutbox,
  createDataAccess,
  markOutboxDelivered,
  type DataAccess,
  type OutboxMessage,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  insertTestSnapshot,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import {
  createDbLedger,
  createGateway,
  type ModelTransport,
  type TransportRequest,
} from '@autopilot/llm-gateway';
import { createLogger, scrubSentryEvent } from '@autopilot/observability';
import { captureLogs, installTestTracer } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createGatewayEmailModel } from '../classifier/classify.js';
import { createGmailConnectService, type OAuthStateStore } from './connect.js';
import { GoogleHttpError } from './google-http.js';
import { createGmailWorker, type GmailWorker } from './worker.js';
import { FakeGoogle } from './__tests__/fake-google.js';
import { PUSH, pushSigner } from './__tests__/push-token.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const it = originIt(vitestIt);

/** Strings that must never reach a sink. */
const SUBJECT_MARK = 'ZQXSUBJECTMARK';
const BODY_MARK = 'ZQXBODYMARK';
const ADDRESS_MARK = 'zqxsender';

function memoryStates(): OAuthStateStore {
  const m = new Map<string, string>();
  return {
    put: (k, v) => Promise.resolve(void m.set(k, v)),
    take: (k) => {
      const v = m.get(k) ?? null;
      m.delete(k);
      return Promise.resolve(v);
    },
  };
}

const MAIL = {
  rejection: {
    from: `Initech Example <${ADDRESS_MARK}@ashbyhq.com>`,
    subject: `Your application to Initech Example ${SUBJECT_MARK}`,
    text: `Hi Morgan,\n\nThank you for your interest in the Frontend Engineer position at Initech Example. After careful review, we have decided not to move forward with your application at this time. ${BODY_MARK}\n\nInitech Example Recruiting`,
  },
  interview: {
    from: `Hooli Example <${ADDRESS_MARK}@smartrecruiters.com>`,
    subject: `Interview invitation: Product Designer ${SUBJECT_MARK}`,
    text: `Hi Morgan,\n\nWe'd like to invite you to a 15-minute phone screen with our recruiting team. ${BODY_MARK}\n\nPlease pick a time that works for you: https://calendly.com/hmgx3dym3z/phone-screen\n\nElena`,
  },
  verification: {
    from: `Stark Example <${ADDRESS_MARK}@smartrecruiters.com>`,
    subject: `Your verification code ${SUBJECT_MARK}`,
    text: `Your Stark Example careers verification code is 491798. It expires in 10 minutes. ${BODY_MARK}`,
  },
  ambiguous: {
    from: `Priya <${ADDRESS_MARK}@example-robotics.com>`,
    subject: `Hello ${SUBJECT_MARK}`,
    text: `Following up about the role and the team. ${BODY_MARK}`,
  },
};

describe.skipIf(DATABASE_URL === undefined)('Gmail integration (Postgres, fake Google)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  /**
   * What the Gmail fleet itself runs on (CO-28): system and user transactions run as the narrow
   * `autopilot_gmail` role (SET ROLE drops the test session's own privileges), so the whole suite
   * below proves the group's grants and policies cover sync, undo, disconnect, purge, the poll, the
   * outbox claim and the ledger. `data` stands in for the API, which does consent and push.
   */
  let workerData: DataAccess;
  const users = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as const;
  const [alice, bob, carol, dana] = users;
  const google = new FakeGoogle();
  const kms = new LocalKms();
  const credentialsKey = kms.createKey();
  const cipher = new CredentialCipher(kms, credentialsKey);
  const signer = pushSigner();
  const logs = captureLogs();
  const spans = installTestTracer();
  const logger = createLogger({
    service: 'workers',
    env: 'test',
    version: 't',
    level: 'debug',
    destination: logs.stream,
  });
  const modelRequests: TransportRequest[] = [];
  const transport: ModelTransport = {
    kind: 'replay',
    send: (req) => {
      modelRequests.push(req);
      return Promise.resolve({
        text: '{"category":"recruiter_outreach","confidence":0.9}',
        stopReason: 'end_turn',
        refusalCategory: null,
        usage: { inputTokens: 500, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 },
      });
    },
  };
  let worker: GmailWorker;
  const connectWith = (userCap?: number) =>
    createGmailConnectService({
      data,
      oauth: google.oauth(),
      gmail: google.gmail(),
      sealer: cipher,
      states: memoryStates(),
      push: PUSH,
      jwks: signer.jwks,
      logger,
      ...(userCap === undefined ? {} : { userCap }),
    });
  let svc: ReturnType<typeof connectWith>;

  const connect = async (
    s: typeof svc,
    userId: string,
    email: string,
    opts?: Parameters<FakeGoogle['issueCode']>[1],
  ) => {
    const { url } = await s.startConnect(userId);
    const state = new URL(url).searchParams.get('state') ?? '';
    return s.completeConnect(userId, { code: google.issueCode(email, opts), state });
  };

  /** Delivers due gmail.* outbox messages to the worker, as the dispatcher does. */
  async function drain(): Promise<string[]> {
    const req = { scope: 'outbox_drain' as const, reason: 'test', trace: testTraceOrigin() };
    const msgs = await workerData.withSystemTx(req, (tx) =>
      claimOutbox(tx, 50, ['gmail.sync', 'gmail.undo', 'gmail.disconnect']),
    );
    for (const m of msgs as OutboxMessage<'gmail.sync' | 'gmail.undo' | 'gmail.disconnect'>[]) {
      const p = m.payload as { userId: string; historyId?: string; emailEventId?: string };
      if (m.topic === 'gmail.sync') await worker.sync(p.userId, p.historyId ?? null);
      if (m.topic === 'gmail.undo') await worker.undo(p.userId, p.emailEventId ?? '');
      if (m.topic === 'gmail.disconnect') await worker.disconnect(p.userId, m.attempts);
    }
    await workerData.withSystemTx(req, (tx) => markOutboxDelivered(tx, msgs));
    return msgs.map((m) => m.topic);
  }

  const events = async (userId: string) =>
    (
      await tdb.pool.query<{
        gmail_message_id: string;
        category: string;
        action_taken: string;
        dry_run: boolean;
        sender_domain: string | null;
        id: string;
      }>(
        'SELECT id, gmail_message_id, category, action_taken, dry_run, sender_domain FROM email_events WHERE user_id = $1',
        [userId],
      )
    ).rows;

  const push = (email: string) => {
    const box = google.mailbox(email);
    return svc.handlePush(signer.token(), signer.body(email, box.history));
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    workerData = createDataAccess({
      connectionString: url.href,
      max: 4,
      systemRole: 'autopilot_gmail',
      userRole: 'autopilot_gmail',
    });
    for (const [i, id] of users.entries())
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${String(i)}`,
        `${String(i)}@x.test`,
      ]);
    svc = connectWith();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger: createDbLedger(workerData),
    });
    worker = createGmailWorker({
      data: workerData,
      oauth: google.oauth(),
      gmail: google.gmail(),
      opener: cipher,
      topicName: 'projects/autopilot-test/topics/gmail',
      model: (userId) => createGatewayEmailModel(gateway, userId),
      logger,
    });
  });

  afterAll(async () => {
    await workerData.close();
    await data.close();
    await tdb.drop();
  });

  describe('consent', () => {
    it('connects in dry-run with the refresh token encrypted under the credentials key (AC 1)', async () => {
      const status = await connect(svc, alice, 'alice@gmail.test');
      expect(status).toMatchObject({ connected: true, status: 'active', mode: 'dry_run' });
      const row = (
        await tdb.pool.query<{ id: string; enc_refresh_token: Buffer; email: string }>(
          'SELECT id, enc_refresh_token, email FROM gmail_connections WHERE user_id = $1',
          [alice],
        )
      ).rows[0];
      expect(row?.email).toBe('alice@gmail.test');
      const [refresh] = [...google.grants.keys()];
      expect(row?.enc_refresh_token.toString('latin1')).not.toContain(refresh ?? '?');
      const plain = await cipher.decrypt(
        {
          userId: alice,
          table: 'gmail_connections',
          column: 'enc_refresh_token',
          rowId: row?.id ?? '',
        },
        row?.enc_refresh_token ?? Buffer.alloc(0),
      );
      expect(google.grants.has(plain)).toBe(true);
      expect(kms.calls.every((c) => c.keyId === credentialsKey)).toBe(true);
      // A different row id (or user) cannot decrypt it: the context binds the row.
      await expect(
        cipher.decrypt(
          {
            userId: bob,
            table: 'gmail_connections',
            column: 'enc_refresh_token',
            rowId: row?.id ?? '',
          },
          row?.enc_refresh_token ?? Buffer.alloc(0),
        ),
      ).rejects.toThrow();
      const audit = await tdb.pool.query(
        "SELECT 1 FROM audit_events WHERE user_id = $1 AND action = 'gmail.connect'",
        [alice],
      );
      expect(audit.rowCount).toBe(1);
    });

    it('state is single-use and bound to the user', async () => {
      const { url } = await svc.startConnect(bob);
      const state = new URL(url).searchParams.get('state') ?? '';
      await expect(
        svc.completeConnect(carol, { code: google.issueCode('x@gmail.test'), state }),
      ).rejects.toMatchObject({ code: 'forbidden' });
      await expect(
        svc.completeConnect(bob, { code: google.issueCode('x@gmail.test'), state }),
      ).rejects.toMatchObject({ code: 'forbidden' });
    });

    it('refuses a grant without gmail.modify or without a refresh token, and revokes it', async () => {
      const before = google.revoked.length;
      await expect(connect(svc, bob, 'bob@gmail.test', { scope: 'openid' })).rejects.toMatchObject({
        code: 'invalid_request',
      });
      await expect(
        connect(svc, bob, 'bob@gmail.test', { withRefresh: false }),
      ).rejects.toMatchObject({ code: 'invalid_request' });
      expect(google.revoked.length).toBe(before + 2);
      expect((await svc.status(bob)).connected).toBe(false);
    });

    it('one mailbox per account, one account per mailbox (S3, AB-06)', async () => {
      const before = google.revoked.length;
      await expect(connect(svc, bob, 'ALICE@gmail.test')).rejects.toMatchObject({
        code: 'conflict',
      });
      await expect(connect(svc, alice, 'second@gmail.test')).rejects.toMatchObject({
        code: 'conflict',
      });
      expect(google.revoked.length).toBe(before + 2);
      const n = await tdb.pool.query('SELECT 1 FROM gmail_connections');
      expect(n.rowCount).toBe(1);
    });

    it('stops at the unverified-app cap (AC 4)', async () => {
      await expect(connect(connectWith(1), bob, 'bob@gmail.test')).rejects.toMatchObject({
        code: 'conflict',
        message: expect.stringContaining('full') as unknown,
      });
      expect((await svc.status(bob)).connected).toBe(false);
      await connect(connectWith(2), bob, 'bob@gmail.test');
      await expect(connect(connectWith(2), carol, 'carol@gmail.test')).rejects.toMatchObject({
        code: 'conflict',
      });
    });

    it('runs the first sync: starts the watch and reads nothing older than consent', async () => {
      expect(await drain()).toEqual(['gmail.sync', 'gmail.sync']);
      expect(google.mailbox('alice@gmail.test').watching).toBe(true);
      expect((await events(alice)).length).toBe(0);
      // Mail after consent is read on the next push.
      google.deliver('alice@gmail.test', MAIL.rejection);
      await push('alice@gmail.test');
      await drain();
      expect((await events(alice)).length).toBe(1);
    });
  });

  describe('push intake (S1, TM-INB-06)', () => {
    it('rejects a forged push and ignores unknown mailboxes', async () => {
      const forged = pushSigner();
      await expect(
        svc.handlePush(forged.token(), forged.body('alice@gmail.test', 99999)),
      ).rejects.toMatchObject({ code: 'unauthenticated' });
      await expect(
        svc.handlePush(
          signer.token({ aud: 'https://evil.example' }),
          signer.body('alice@gmail.test', 1),
        ),
      ).rejects.toMatchObject({ code: 'unauthenticated' });
      await svc.handlePush(signer.token(), signer.body('nobody@gmail.test', 5));
      expect(await drain()).toEqual([]);
    });
  });

  describe('triage', () => {
    const ids: Record<string, string> = {};

    it('dry run records what it would do and changes nothing', async () => {
      ids['interview'] = google.deliver('alice@gmail.test', MAIL.interview);
      ids['verification'] = google.deliver('alice@gmail.test', MAIL.verification);
      await push('alice@gmail.test');
      await drain();
      const ev = await events(alice);
      expect(ev.every((e) => e.dry_run)).toBe(true);
      expect(ev.find((e) => e.gmail_message_id === ids['interview'])).toMatchObject({
        category: 'interview_scheduling',
        action_taken: 'label',
      });
      for (const id of Object.values(ids))
        expect(google.labelNames('alice@gmail.test', id)).toEqual(['INBOX', 'UNREAD']);
      // T-506: the interview request becomes one queue item with its verified link.
      const items = await tdb.pool.query<{
        status: string;
        scheduling_url: string | null;
        provider: string | null;
      }>('SELECT status, scheduling_url, provider FROM interview_items WHERE user_id = $1', [
        alice,
      ]);
      expect(items.rows).toEqual([
        {
          status: 'to_schedule',
          scheduling_url: 'https://calendly.com/hmgx3dym3z/phone-screen',
          provider: 'calendly',
        },
      ]);
    });

    it('active mode labels and archives only rejections; interviews and codes stay put', async () => {
      await svc.setMode(alice, 'active');
      ids['rejection'] = google.deliver('alice@gmail.test', MAIL.rejection);
      ids['interview2'] = google.deliver('alice@gmail.test', MAIL.interview);
      ids['code2'] = google.deliver('alice@gmail.test', MAIL.verification);
      ids['spoofed'] = google.deliver('alice@gmail.test', { ...MAIL.rejection, auth: 'none' });
      ids['ambiguous'] = google.deliver('alice@gmail.test', MAIL.ambiguous);
      await push('alice@gmail.test');
      await drain();
      const box = 'alice@gmail.test';
      expect(google.labelNames(box, ids['rejection'] ?? '')).toEqual([
        'UNREAD',
        'Autopilot/Rejection',
      ]);
      expect(google.labelNames(box, ids['interview2'] ?? '')).toEqual([
        'INBOX',
        'UNREAD',
        'Autopilot/Interview',
      ]);
      expect(google.labelNames(box, ids['code2'] ?? '')).toEqual(['INBOX', 'UNREAD']);
      expect(google.labelNames(box, ids['spoofed'] ?? '')).toContain('INBOX');
      expect(google.labelNames(box, ids['ambiguous'] ?? '')).toEqual([
        'INBOX',
        'UNREAD',
        'Autopilot/Recruiter',
      ]);
      const ev = await events(alice);
      expect(ev.find((e) => e.gmail_message_id === ids['rejection'])).toMatchObject({
        action_taken: 'label_archive',
        dry_run: false,
        sender_domain: 'ashbyhq.com',
      });
      expect(ev.find((e) => e.gmail_message_id === ids['code2'])).toMatchObject({
        category: 'verification_code',
        action_taken: 'none',
      });
      // A second push for the same history changes nothing and records nothing twice.
      await push(box);
      await drain();
      expect((await events(alice)).length).toBe(ev.length);
    });

    it('undo restores the inbox within 30 days', async () => {
      const ev = (await events(alice)).find((e) => e.gmail_message_id === ids['rejection']);
      await svc.requestUndo(alice, ev?.id ?? '');
      await expect(svc.requestUndo(bob, ev?.id ?? '')).rejects.toMatchObject({ code: 'not_found' });
      expect(await drain()).toEqual(['gmail.undo']);
      expect(google.labelNames('alice@gmail.test', ids['rejection'] ?? '')).toEqual([
        'UNREAD',
        'INBOX',
      ]);
      const activity = await svc.activity(alice);
      expect(activity.find((a) => a.id === ev?.id)?.undoneAt).toBeInstanceOf(Date);
      expect(activity.every((a) => !('subject' in a) && !('senderAddress' in a))).toBe(true);
    });

    it('a history id Gmail no longer has resets the cursor without guessing', async () => {
      const box = google.mailbox('alice@gmail.test');
      box.oldest = box.history + 1;
      google.deliver('alice@gmail.test', MAIL.rejection);
      expect(await worker.sync(alice, null)).toMatchObject({ outcome: 'history_reset' });
      box.oldest = 0;
    });

    it('a grant revoked at Google marks the connection revoked', async () => {
      for (const [token, email] of google.grants)
        if (email === 'bob@gmail.test') google.grants.delete(token);
      expect(await worker.sync(bob, null)).toMatchObject({ outcome: 'revoked' });
      expect((await svc.status(bob)).status).toBe('revoked');
    });
  });

  describe('email outcomes (T-728, docs/design/T-728-email-outcomes.md)', () => {
    const box = 'dana@gmail.test';
    let appId = '';
    /** A submitted Ashby application at "Initech Example" (test-only history, triggers off). */
    async function submittedApplication(): Promise<string> {
      const client = await tdb.pool.connect();
      try {
        await client.query('BEGIN');
        const one = async (text: string, values: unknown[]) =>
          (await client.query<{ id: string }>(text, values)).rows[0]?.id as string;
        const company = await one(
          'INSERT INTO companies (name, normalized_name) VALUES ($1, $2) RETURNING id',
          ['Initech Example', 'initech example'],
        );
        const job = await one(
          "INSERT INTO jobs (title, company_id, terms_flags, content_hash) VALUES ('Frontend Engineer', $1, $2::jsonb, 'h-t728') RETURNING id",
          [company, JSON.stringify(TEST_TERMS_FLAGS)],
        );
        const id = await one(
          "INSERT INTO applications (user_id, job_id, ats, state) VALUES ($1, $2, 'ashby', 'queued') RETURNING id",
          [dana, job],
        );
        await insertTestSnapshot(client, dana, id);
        await client.query('SET LOCAL session_replication_role = replica');
        await client.query("UPDATE applications SET state = 'submitted' WHERE id = $1", [id]);
        await client.query(
          "INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor, created_at) VALUES ($1, $2, 'queued', 'submitted', 'test_seed', 'system', now() - interval '2 days')",
          [dana, id],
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
    const stateOf = async () =>
      (
        await tdb.pool.query<{ state: string }>('SELECT state FROM applications WHERE id = $1', [
          appId,
        ])
      ).rows[0]?.state;
    const eventCount = async () =>
      (await tdb.pool.query('SELECT 1 FROM application_events WHERE application_id = $1', [appId]))
        .rowCount;

    it('an authenticated rejection moves its one application, links, audits and announces it with undo', async () => {
      appId = await submittedApplication();
      await connect(svc, dana, box);
      await svc.setMode(dana, 'active');
      const msg = google.deliver(box, MAIL.rejection);
      await push(box);
      await drain();
      expect(await stateOf()).toBe('rejected');
      const ev = (await events(dana)).find((e) => e.gmail_message_id === msg);
      const link = await tdb.pool.query<{ linked_application_id: string }>(
        'SELECT linked_application_id FROM email_events WHERE id = $1',
        [ev?.id],
      );
      expect(link.rows[0]?.linked_application_id).toBe(appId);
      const undo = await tdb.pool.query<{ action: string }>(
        'SELECT action FROM undo_log WHERE email_event_id = $1 ORDER BY action',
        [ev?.id],
      );
      expect(undo.rows.map((r) => r.action)).toEqual(['application_transition', 'label_archive']);
      const audit = await tdb.pool.query<{ actor: string; target_type: string }>(
        "SELECT actor, target_type FROM audit_events WHERE action = 'application.email_outcome' AND target_id = $1",
        [ev?.id],
      );
      expect(audit.rows).toEqual([{ actor: 'system:email_outcome', target_type: 'email_event' }]);
      // Condition 2: the notice names the email, so it carries the undo; never silent.
      const notice = await tdb.pool.query<{ payload: { toState: string; emailEventId?: string } }>(
        "SELECT payload FROM outbox WHERE topic = 'notify.status_change' AND payload->>'applicationId' = $1",
        [appId],
      );
      expect(notice.rows.map((r) => r.payload)).toMatchObject([
        { toState: 'rejected', emailEventId: ev?.id },
      ]);
      // A replay of the same history decides nothing twice.
      const before = await eventCount();
      await push(box);
      await drain();
      expect(await eventCount()).toBe(before);
    });

    it('undo from Inbox restores the application and the labels', async () => {
      const ev = (await events(dana))[0];
      expect(await svc.requestUndo(dana, ev?.id ?? '')).toBe('reverted');
      expect(await stateOf()).toBe('submitted');
      expect(await drain()).toEqual(['gmail.undo']);
      expect(google.labelNames(box, ev?.gmail_message_id ?? '')).toContain('INBOX');
      // The undo is used: asking again moves nothing.
      const after = await eventCount();
      await svc.requestUndo(dana, ev?.id ?? '');
      expect(await eventCount()).toBe(after);
    });

    it('undo after the user moved the application on keeps it, says so, and still restores the labels', async () => {
      const msg = google.deliver(box, MAIL.rejection);
      await push(box);
      await drain();
      expect(await stateOf()).toBe('rejected');
      const ev = (await events(dana)).find((e) => e.gmail_message_id === msg);
      // The user's own later change (test-only, as the application page would record it).
      await tdb.pool.query(
        "INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor) VALUES ($1, $2, 'rejected', 'rejected', 'note', $3)",
        [dana, appId, `user:${dana}`],
      );
      expect(await svc.requestUndo(dana, ev?.id ?? '')).toBe('kept');
      expect(await stateOf()).toBe('rejected');
      expect(await drain()).toEqual(['gmail.undo']);
      expect(google.labelNames(box, msg)).toContain('INBOX');
    });

    it('unauthenticated mail naming the company moves nothing', async () => {
      const before = await stateOf();
      google.deliver(box, { ...MAIL.rejection, auth: 'none' });
      await push(box);
      await drain();
      expect(await stateOf()).toBe(before);
    });
  });

  describe('interview invitations (T-847)', () => {
    const box = 'dana@gmail.test';
    const ics = (method: string, sequence: number, start: string): string =>
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        `METHOD:${method}`,
        'BEGIN:VEVENT',
        'UID:t847-evt@cal.example',
        `SEQUENCE:${String(sequence)}`,
        `DTSTART;TZID=America/Los_Angeles:${start}`,
        'DTEND;TZID=America/Los_Angeles:20261230T094500',
        'LOCATION:https://meet.google.com/abc-defg-hij',
        'ORGANIZER;CN=Dana Recruiter:mailto:dana.r@hooli.example',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');
    const rows = async () =>
      (
        await tdb.pool.query<{
          scheduled_at: Date | null;
          cancelled_at: Date | null;
          meeting_url: string | null;
          interviewers: string[] | null;
          time_zone: string | null;
        }>(
          `SELECT i.scheduled_at, i.cancelled_at, v.meeting_url, v.interviewers, v.time_zone
             FROM interview_items i JOIN interview_invitations v ON v.interview_item_id = i.id
            WHERE i.user_id = $1`,
          [dana],
        )
      ).rows;
    const itemCount = async () =>
      Number(
        (
          await tdb.pool.query<{ count: string }>(
            'SELECT count(*) FROM interview_items WHERE user_id = $1',
            [dana],
          )
        ).rows[0]?.count,
      );

    it('AC 3: an invitation, its reschedule and its cancellation are one item', async () => {
      google.deliver(box, { ...MAIL.interview, calendar: ics('REQUEST', 0, '20261230T090000') });
      await push(box);
      await drain();
      const first = await rows();
      expect(first).toHaveLength(1);
      expect(first[0]).toMatchObject({
        meeting_url: 'https://meet.google.com/abc-defg-hij',
        interviewers: ['Dana Recruiter'],
        time_zone: 'America/Los_Angeles',
      });
      expect(first[0]?.scheduled_at).toEqual(new Date('2026-12-30T17:00:00Z'));
      const items = await itemCount();

      // The organizer moves it: a new email with the same UID, no interview words needed.
      google.deliver(box, {
        from: MAIL.interview.from,
        subject: 'Updated invitation: Product Designer',
        text: 'This event has been updated.',
        calendar: ics('REQUEST', 1, '20261231T110000'),
      });
      await push(box);
      await drain();
      expect(await itemCount()).toBe(items);
      expect((await rows())[0]?.scheduled_at).toEqual(new Date('2026-12-31T19:00:00Z'));

      google.deliver(box, {
        from: MAIL.interview.from,
        subject: 'Canceled: Product Designer',
        text: 'This event has been canceled.',
        calendar: ics('CANCEL', 2, '20261231T110000'),
      });
      await push(box);
      await drain();
      expect(await itemCount()).toBe(items);
      expect((await rows())[0]?.cancelled_at).not.toBeNull();
    });

    it('AC 3: an unauthenticated cancel, or one from another organizer, changes nothing', async () => {
      const uid = 't847-evt-forged@cal.example';
      const forged = (method: string, sequence: number, organizer: string): string =>
        ics(method, sequence, '20261230T090000')
          .replace('t847-evt@cal.example', uid)
          .replace('dana.r@hooli.example', organizer);
      google.deliver(box, {
        ...MAIL.interview,
        calendar: forged('REQUEST', 0, 'dana.r@hooli.example'),
      });
      await push(box);
      await drain();
      const state = async () =>
        (
          await tdb.pool.query<{ cancelled_at: Date | null; sequence: number }>(
            `SELECT i.cancelled_at, v.sequence FROM interview_items i
               JOIN interview_invitations v ON v.interview_item_id = i.id
              WHERE v.ical_uid = $1`,
            [uid],
          )
        ).rows[0];
      expect(await state()).toMatchObject({ cancelled_at: null, sequence: 0 });
      // Same organizer but the mail fails authentication.
      google.deliver(box, {
        ...MAIL.interview,
        auth: 'none',
        calendar: forged('CANCEL', 5, 'dana.r@hooli.example'),
      });
      // Authenticated, but a different organizer.
      google.deliver(box, {
        from: MAIL.interview.from,
        subject: 'Canceled: Product Designer',
        text: 'This event has been canceled.',
        calendar: forged('CANCEL', 6, 'mallory@phish.example'),
      });
      await push(box);
      await drain();
      expect(await state()).toMatchObject({ cancelled_at: null, sequence: 0 });
    });

    it('a link from an unauthenticated sender is not kept', async () => {
      google.deliver(box, {
        ...MAIL.interview,
        auth: 'none',
        calendar: ics('REQUEST', 0, '20261230T090000').replace('t847-evt', 't847-evt-b'),
      });
      await push(box);
      await drain();
      const bad = await tdb.pool.query<{ meeting_url: string | null }>(
        "SELECT meeting_url FROM interview_invitations WHERE ical_uid = 't847-evt-b@cal.example'",
      );
      // Unauthenticated mail makes no item (the classifier will not call it an interview), so no row.
      expect(bad.rows.every((r) => r.meeting_url === null)).toBe(true);
    });
  });

  describe('no message content in any sink (AC 2, S2, TM-INB-02)', () => {
    it('Sentry: an error from a failing sync carries no content', async () => {
      const failing = createGmailWorker({
        data: workerData,
        oauth: google.oauth(),
        gmail: {
          ...google.gmail(),
          modifyLabels: () => Promise.reject(new GoogleHttpError(500, 'messages.modify')),
        },
        opener: cipher,
        topicName: 'projects/autopilot-test/topics/gmail',
        model: null,
        logger,
      });
      google.deliver('alice@gmail.test', MAIL.rejection);
      const err = await failing.sync(alice, null).then(
        () => null,
        (e: unknown) => e as Error,
      );
      expect(err).toBeInstanceOf(GoogleHttpError);
      const event = scrubSentryEvent({
        message: err?.message ?? '',
        exception: { values: [{ type: err?.name ?? '', value: err?.message ?? '' }] },
      });
      const json = JSON.stringify(event);
      for (const mark of [SUBJECT_MARK, BODY_MARK, ADDRESS_MARK]) expect(json).not.toContain(mark);
    });

    it('database (every table, LLM ledger included), logs and traces', async () => {
      // The model did see minimized content (that is its job); everything else must not.
      expect(modelRequests.length).toBeGreaterThan(0);
      const ledger = await tdb.pool.query("SELECT 1 FROM llm_calls WHERE route = 'classifyEmail'");
      expect(ledger.rowCount).toBeGreaterThan(0);

      const tables = await tdb.pool.query<{ table_name: string }>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
      );
      for (const { table_name } of tables.rows) {
        const dump = await tdb.pool.query<{ j: string }>(
          `SELECT coalesce(string_agg(row_to_json(t)::text, E'\\n'), '') AS j FROM "${table_name}" t`,
        );
        const text = (dump.rows[0]?.j ?? '').toLowerCase();
        for (const mark of [SUBJECT_MARK, BODY_MARK, ADDRESS_MARK])
          expect(text, table_name).not.toContain(mark.toLowerCase());
      }
      const logText = logs.raw();
      expect(logText.length).toBeGreaterThan(0);
      const spanText = JSON.stringify(
        spans
          .getFinishedSpans()
          .map((s) => ({ name: s.name, attributes: s.attributes, events: s.events })),
      );
      expect(spans.getFinishedSpans().some((s) => s.name === 'gmail.sync')).toBe(true);
      for (const mark of [SUBJECT_MARK, BODY_MARK, ADDRESS_MARK]) {
        expect(logText).not.toContain(mark);
        expect(spanText).not.toContain(mark);
      }
    });
  });

  describe('disconnect (AC 3)', () => {
    it('stops processing at once, then revokes at Google and purges derived data', async () => {
      const refresh = [...google.grants].find(([, e]) => e === 'alice@gmail.test')?.[0];
      await svc.disconnect(alice);
      expect((await svc.status(alice)).status).toBe('disconnecting');
      // Pushes after the request are ignored.
      google.deliver('alice@gmail.test', MAIL.rejection);
      await push('alice@gmail.test');
      expect(await drain()).toEqual(['gmail.disconnect']);
      expect(google.revoked).toContain(refresh);
      expect(google.mailbox('alice@gmail.test').watching).toBe(false);
      for (const table of ['gmail_connections', 'email_events', 'undo_log']) {
        const r = await tdb.pool.query(`SELECT 1 FROM ${table} WHERE user_id = $1`, [alice]);
        expect(r.rowCount, table).toBe(0);
      }
      const audit = await tdb.pool.query(
        "SELECT action FROM audit_events WHERE user_id = $1 AND action LIKE 'gmail.%' ORDER BY created_at",
        [alice],
      );
      expect(audit.rows.map((r: { action: string }) => r.action)).toEqual([
        'gmail.connect',
        'gmail.disconnect',
      ]);
      expect((await svc.status(alice)).status).toBe('not_connected');
      // The mailbox can be connected again afterwards.
      await connect(svc, alice, 'alice@gmail.test');
    });

    it('T-1014: leaves mail that came to an address of ours, and its undo', async () => {
      const { rows } = await tdb.pool.query<{ id: string }>(
        `INSERT INTO email_events (user_id, source, message_key, category)
         VALUES ($1, 'address', decode(repeat('ab', 32), 'hex'), 'rejection') RETURNING id`,
        [alice],
      );
      await tdb.pool.query(
        "INSERT INTO undo_log (user_id, email_event_id, action, expires_at) VALUES ($1, $2, 'x', now() + interval '1 day')",
        [alice, rows[0]?.id],
      );
      expect((await svc.activity(alice)).map((e) => e.id)).not.toContain(rows[0]?.id);
      await svc.disconnect(alice);
      expect(await drain()).toContain('gmail.disconnect');
      const left = await tdb.pool.query(
        'SELECT 1 FROM email_events e JOIN undo_log u ON u.email_event_id = e.id WHERE e.user_id = $1',
        [alice],
      );
      expect(left.rowCount).toBe(1);
      await connect(svc, alice, 'alice@gmail.test');
    });

    it('purges even when Google keeps failing, after the retry budget', async () => {
      await svc.disconnect(alice);
      const flaky = createGmailWorker({
        data: workerData,
        oauth: {
          ...google.oauth(),
          revoke: () => Promise.reject(new GoogleHttpError(503, 'revoke')),
        },
        gmail: google.gmail(),
        opener: cipher,
        topicName: 't',
        model: null,
      });
      await expect(flaky.disconnect(alice, 1, 3)).rejects.toBeInstanceOf(GoogleHttpError);
      expect((await svc.status(alice)).status).toBe('disconnecting');
      await flaky.disconnect(alice, 3, 3);
      expect((await svc.status(alice)).status).toBe('not_connected');
    });
  });
});
