/** T-717 public unsubscribe through the real service and the notify_unsubscribe definer. */
import { randomBytes, randomUUID } from 'node:crypto';
import { unsubscribeTokenHash, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createNotifyService } from './service';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('T-717 unsubscribe service', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const oldKey = { version: 1, key: new Uint8Array(randomBytes(32)) };
  const newKey = { version: 2, key: new Uint8Array(randomBytes(32)) };
  const token = randomBytes(32).toString('base64url');

  const prefs = async () =>
    (
      await tdb.pool.query<{ p: unknown }>(
        'SELECT notification_prefs AS p FROM user_settings WHERE user_id = $1',
        [user],
      )
    ).rows[0]?.p;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app', { max: 2 });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      'u@example.test',
    ]);
    // A link sent while key 1 was current: only its hash under key 1 is stored.
    await tdb.pool.query(
      'INSERT INTO notification_unsubscribe_tokens (user_id, token_hash, generation, key_version) VALUES ($1, $2, 1, 1)',
      [user, Buffer.from(unsubscribeTokenHash(oldKey.key, token))],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('answers the same for an unknown token and changes nothing', async () => {
    const svc = createNotifyService({ data, keys: [newKey, oldKey] });
    await svc.unsubscribe(randomBytes(32).toString('base64url'), 'all');
    expect(await prefs()).toBeUndefined();
  });

  it('redeems a link sent under an older key after a rotation, for one kind', async () => {
    const svc = createNotifyService({ data, keys: [newKey, oldKey] });
    await svc.unsubscribe(token, 'interview');
    expect(await prefs()).toEqual({ kinds: { interview: { email: false } } });
    await svc.unsubscribe(token, 'all');
    // Every kind there is, each with its email off (new_matches is T-963's).
    const kinds = ((await prefs()) as { kinds: Record<string, { email?: boolean }> }).kinds;
    expect(Object.keys(kinds).sort()).toEqual([
      'digest',
      'interview',
      'needs_you',
      'new_matches',
      'ready_on_computer',
      'status_change',
    ]);
    for (const k of Object.values(kinds)) expect(k.email).toBe(false);
    const audit = await tdb.pool.query<{ actor: string }>(
      "SELECT actor FROM audit_events WHERE action = 'notify.unsubscribed'",
    );
    expect(audit.rows.map((r) => r.actor)).toEqual(['link', 'link']);
  });

  it('does not redeem once the old key is retired', async () => {
    await tdb.pool.query('DELETE FROM user_settings');
    await createNotifyService({ data, keys: [newKey] }).unsubscribe(token, 'all');
    expect(await prefs()).toBeUndefined();
  });

  it('refuses to start with no key', () => {
    expect(() => createNotifyService({ data, keys: [] })).toThrow();
  });
});
