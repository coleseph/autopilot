/**
 * T-732 §6 on real Postgres and DBOS: an approval starts one reminder workflow; after the delay it
 * queues one `notify.ready_on_computer` per user per UTC day, however many jobs were approved, and
 * none when the application left the ready list first. The payload holds the user id only.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { applyTransition, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  insertTestSnapshot,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { drainOutboxOnce, startsWorkflow } from './dispatcher.js';
import { configureEngine, launchEngine, shutdownEngine } from './engine.js';
import { readyReminderKey, registerReadyReminder } from './ready-reminder.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('T-732 ready-on-computer reminder', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let reminder: ReturnType<typeof registerReadyReminder>;
  const DAY = new Date('2026-12-23T15:00:00.000Z');

  const newUser = async () => {
    const id = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      id,
      `w_${id}`,
      `${id.slice(0, 8)}@example.test`,
    ]);
    return id;
  };
  /** A One-tap application walked to approved through the state machine. */
  const approved = async (user: string) => {
    const id = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, 'queued', 'one_tap', 'greenhouse') RETURNING id",
        [user],
      )
    ).rows[0]?.id as string;
    for (const event of ['start_draft', 'draft_ready', 'route_to_lane', 'approve'] as const) {
      await data.withUserTx(user, (tx) =>
        applyTransition(tx, {
          applicationId: id,
          event,
          actor: event === 'approve' ? `user:${user}` : 'system',
          trace: testTraceOrigin(),
        }),
      );
    }
    return id;
  };
  const handlers = () => ({
    'application.approved': startsWorkflow('application.approved', reminder, (p) => ({
      applicationId: p.applicationId,
      userId: p.userId,
    })),
  });
  /** Starts every pending reminder and waits for each to finish. */
  const runReminders = async () => {
    const keys = (
      await tdb.pool.query<{ k: string }>(
        "SELECT idempotency_key AS k FROM outbox WHERE topic = 'application.approved' AND status = 'pending'",
      )
    ).rows.map((r) => r.k);
    await drainOutboxOnce(data, handlers());
    return Promise.all(keys.map((k) => DBOS.retrieveWorkflow(k).getResult()));
  };
  const reminders = async (user: string) =>
    (
      await tdb.pool.query<{ k: string; payload: unknown }>(
        "SELECT idempotency_key AS k, payload FROM outbox WHERE topic = 'notify.ready_on_computer' AND user_id = $1",
        [user],
      )
    ).rows;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(`/${tdb.name}`, DATABASE_URL).href;
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    configureEngine({ systemDatabaseUrl: url, logLevel: 'error' });
    reminder = registerReadyReminder(data, { delayMs: 5, now: () => DAY });
    await launchEngine();
  });
  afterAll(async () => {
    await shutdownEngine();
    await data.close();
    await tdb.drop();
  });

  it('two approvals on one day give one reminder, with the user id only', async () => {
    const user = await newUser();
    await approved(user);
    await approved(user);
    const results = await runReminders();
    expect([...results].sort()).toEqual(['already_today', 'queued']);
    const rows = await reminders(user);
    expect(rows.map((r) => r.k)).toEqual([readyReminderKey(user, DAY)]);
    expect(rows[0]?.payload).toEqual({
      userId: user,
      trace: {
        traceparent: expect.stringMatching(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/) as string,
      },
    });
  });

  it('an application submitted before the check gives no reminder', async () => {
    const user = await newUser();
    const id = await approved(user);
    await insertTestSnapshot(tdb.pool, user, id);
    await data.withUserTx(user, (tx) =>
      applyTransition(tx, {
        applicationId: id,
        event: 'mark_submitted_manually',
        actor: `user:${user}`,
        trace: testTraceOrigin(),
      }),
    );
    expect(await runReminders()).toEqual(['not_ready']);
    expect(await reminders(user)).toEqual([]);
  });

  it('a stale approval gives no reminder', async () => {
    const user = await newUser();
    await approved(user);
    await tdb.pool.query(
      "INSERT INTO files (user_id, purpose, object_key, sha256) VALUES ($1, 'resume', $2, $3)",
      [user, `u/${randomUUID()}`, 'a'.repeat(64)],
    );
    expect(await runReminders()).toEqual(['not_ready']);
    expect(await reminders(user)).toEqual([]);
  });
});
