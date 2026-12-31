/**
 * T-963 part 3 on real Postgres: due alerts become one notice per channel with a count only, each
 * email carries the one-click unsubscribe token (AC 3), the alerts are told once, a search's
 * cadence and pause are honoured, and "unsubscribe from all" turns the new-matches email off.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { redeemUnsubscribe, type DataAccess, type Hmac } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { notifyHandlers, type NotifyDeps } from '../notify/deliver.js';
import { TOKEN_PATTERN, tokenHash, type NotifyKey } from '../notify/hash.js';
import { MemoryEmailSender, MemoryPushSender } from '../notify/senders.js';
import { drainOutboxOnce } from '../workflows/dispatcher.js';
import { runSavedSearchNotify } from './notify.js';

const it = originIt(vitestIt);
const NOON = new Date('2026-12-31T12:00:00Z');
const DAY = 24 * 3600 * 1000;

describe.skipIf(DATABASE_URL === undefined)('T-963 part 3: new-matches notices', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let mail: MemoryEmailSender;
  let push: MemoryPushSender;
  let deps: NotifyDeps;
  const user = randomUUID();
  const address = `person-${randomUUID()}@example.test`;
  const keys: NotifyKey[] = [{ version: 1, key: new Uint8Array(randomBytes(32)) }];

  async function search(
    over: { email?: boolean; push?: boolean; cadence?: string; paused?: boolean } = {},
  ): Promise<string> {
    return (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO saved_searches (user_id, name, filters, cadence, by_email, by_push, paused)
         VALUES ($1, 'Private name', '{}'::jsonb, $2, $3, $4, $5) RETURNING id`,
        [
          user,
          over.cadence ?? 'instant',
          over.email ?? true,
          over.push ?? false,
          over.paused === true,
        ],
      )
    ).rows[0]?.id as string;
  }
  async function alert(searchId: string, ageMs = 0): Promise<void> {
    const role = (
      await tdb.pool.query<{ id: string }>('INSERT INTO job_roles DEFAULT VALUES RETURNING id')
    ).rows[0]?.id;
    await tdb.pool.query(
      'INSERT INTO saved_search_alerts (user_id, role_id, search_id, found_at) VALUES ($1, $2, $3, $4)',
      [user, role, searchId, new Date(NOON.getTime() - ageMs)],
    );
  }
  const notifyRun = () => runSavedSearchNotify({ data, now: () => NOON });
  const drain = () => drainOutboxOnce(data, notifyHandlers(deps));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      address,
    ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    mail = new MemoryEmailSender();
    push = new MemoryPushSender();
    deps = {
      data,
      email: mail,
      push,
      notifyKeys: keys,
      now: () => NOON,
      pushTargets: () =>
        Promise.resolve([
          {
            provider: 'webpush',
            endpoint: 'https://push.example.test/e',
            p256dh: 'k',
            authSecret: 's',
          },
        ]),
    };
    for (const t of ['outbox', 'notifications', 'saved_search_alerts', 'saved_searches'])
      await tdb.pool.query(`DELETE FROM ${t}`);
    await tdb.pool.query('DELETE FROM user_settings');
  });

  it('T-963 AC 3: an email-only search sends one email with a count and the one-click unsubscribe token, and no push', async () => {
    const s = await search({ email: true, push: false });
    await alert(s);
    await alert(s);
    expect(await notifyRun()).toEqual({ people: 1, queued: 1 });
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(push.sent).toHaveLength(0);
    const sent = mail.sent[0];
    expect(sent?.unsubscribeToken).toMatch(TOKEN_PATTERN);
    expect(sent?.kind).toBe('new_matches');
    expect(sent?.text).toContain('2 new jobs match');
    expect(`${sent?.subject} ${sent?.text}`).not.toContain('Private name');
  });

  it('tells each alert once: a second run queues nothing and sends nothing', async () => {
    const s = await search({ email: true, push: true });
    await alert(s);
    expect(await notifyRun()).toEqual({ people: 1, queued: 2 });
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(push.sent).toHaveLength(1);
    expect(await notifyRun()).toEqual({ people: 0, queued: 0 });
    await drain();
    expect(mail.sent).toHaveLength(1);
  });

  it('holds a daily search for a day and a weekly one for a week, and leaves a paused search alone', async () => {
    const daily = await search({ cadence: 'daily' });
    const weekly = await search({ cadence: 'weekly' });
    const paused = await search({ paused: true });
    await alert(daily, DAY / 2);
    await alert(weekly, 3 * DAY);
    await alert(paused, 30 * DAY);
    expect(await notifyRun()).toEqual({ people: 0, queued: 0 });
    await alert(daily, 2 * DAY);
    await alert(weekly, 8 * DAY);
    expect(await notifyRun()).toEqual({ people: 1, queued: 1 });
    await drain();
    expect(mail.sent[0]?.text).toContain('2 new jobs match');
  });

  it('unsubscribe from all turns off the new-matches email', async () => {
    const s = await search();
    await alert(s);
    await notifyRun();
    await drain();
    const token = mail.sent[0]?.unsubscribeToken ?? '';
    const hash = tokenHash(keys[0] as NotifyKey, token);
    await data.withSystemTx(
      { scope: 'notification_unsubscribe', reason: 'test redeem', trace: testTraceOrigin() },
      (tx) => redeemUnsubscribe(tx, hash, 'all'),
    );
    await alert(s);
    await notifyRun();
    await drain();
    expect(mail.sent).toHaveLength(1);
  });
});
