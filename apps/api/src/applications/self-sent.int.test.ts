/** T-1021 API half on real Postgres: the snapshot, the event, the audit row, a second press, and another user's application. */
import {
  createTestDatabase,
  DATABASE_URL,
  seedApplication,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { UserKey } from '@autopilot/crypto';
import type { DataAccess } from '@autopilot/db';
import { randomBytes, randomUUID } from 'node:crypto';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';

const it = originIt(vitestIt);
import { createApplicationsService } from './service';

describe.skipIf(DATABASE_URL === undefined)('T-1021 mark sent (API)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  const keyA = new UserKey(a, 1, randomBytes(32));
  const q = async <T extends object>(text: string, values: unknown[]) =>
    (await tdb.pool.query<T>(text, values)).rows;
  const svc = () =>
    createApplicationsService({
      adapters: [],
      allowFixtureHosts: false,
      selfSent: {
        db: data,
        keys: {
          get: (u) => (u === a ? Promise.resolve(keyA) : Promise.reject(new Error('no key'))),
        },
      },
    });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app', { max: 4 });
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `w_${n}${id.slice(0, 4)}`,
        `${n}@example.test`,
      ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-1021 AC 7: writes the snapshot, the event with reason user_reported and an audit row; a second press changes nothing', async () => {
    const id = await seedApplication(tdb.pool, { userId: a, state: 'awaiting_review' });
    expect(await svc().markSent(a, id)).toEqual({ state: 'submitted' });
    expect(
      await q('SELECT 1 FROM application_snapshots WHERE application_id = $1', [id]),
    ).toHaveLength(1);
    const ev = await q<{ event: string; actor: string; reason: string }>(
      "SELECT event, actor, reason FROM application_events WHERE application_id = $1 AND event = 'mark_submitted_manually'",
      [id],
    );
    expect(ev).toEqual([
      { event: 'mark_submitted_manually', actor: `user:${a}`, reason: 'user_reported' },
    ]);
    expect(
      await q(
        "SELECT 1 FROM audit_events WHERE user_id = $1 AND action = 'application.submit.self_reported'",
        [a],
      ),
    ).toHaveLength(1);
    expect(await svc().markSent(a, id)).toEqual({ state: 'submitted' });
    expect(
      await q(
        "SELECT 1 FROM application_events WHERE application_id = $1 AND event = 'mark_submitted_manually'",
        [id],
      ),
    ).toHaveLength(1);
  });

  it('T-1021 AC 4: a sending application is refused with a conflict', async () => {
    const id = await seedApplication(tdb.pool, { userId: a, state: 'submitting' });
    await expect(svc().markSent(a, id)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('answers not found for another person’s application', async () => {
    const id = await seedApplication(tdb.pool, { userId: b, state: 'awaiting_review' });
    await expect(svc().markSent(a, id)).rejects.toMatchObject({ code: 'not_found' });
  });
});
