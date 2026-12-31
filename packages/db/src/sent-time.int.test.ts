/**
 * T-952: `applications.submitted_at` says when an application was sent. The daily count of automatic
 * sends, a second application to the same role, a profile's usage and the health of a send route all
 * read it, so the move to `submitted` has to write it.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  DATABASE_URL,
  insertTestSnapshot,
  loginDatabase,
  seedApplication,
  type TestDatabase,
} from './__tests__/db.js';
import { applyTransition } from './applications.js';
import type { Database } from './client.js';
import { withUserTx } from './tx.js';

type Event = Parameters<typeof applyTransition>[1]['event'];

describe.skipIf(DATABASE_URL === undefined)('T-952 the time an application was sent', () => {
  let tdb: TestDatabase;
  let app: Database;
  const user = randomUUID();
  const actor = `user:${user}` as const;

  const step = (applicationId: string, event: Event, extra: object = {}) =>
    withUserTx(app, user, (tx) =>
      applyTransition(tx, { applicationId, event, actor, trace: testTraceOrigin(), ...extra }),
    );
  const sentAt = async (id: string) =>
    (
      await tdb.pool.query<{ at: Date | null }>(
        'SELECT submitted_at AS at FROM applications WHERE id = $1',
        [id],
      )
    ).rows[0]?.at;
  const eventAt = async (id: string, event: Event) =>
    (
      await tdb.pool.query<{ at: Date }>(
        'SELECT created_at AS at FROM application_events WHERE application_id = $1 AND event = $2',
        [id, event],
      )
    ).rows[0]?.at;
  const seeded = async (state: string) => {
    const id = await seedApplication(tdb.pool, { userId: user, state });
    await insertTestSnapshot(tdb.pool, user, id);
    return id;
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDatabase(tdb, 'app');
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      `${user}@example.test`,
    ]);
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('is stored with the send, and later moves keep it', async () => {
    const id = await seeded('approved');
    await step(id, 'start_submit');
    expect(await sentAt(id)).toBeNull();
    await step(id, 'submit_succeeded');
    const at = await sentAt(id);
    expect(at).toEqual(await eventAt(id, 'submit_succeeded'));
    await step(id, 'withdraw');
    expect(await sentAt(id)).toEqual(at);
  });

  it('is stored when the person sends on the employer’s page, and goes when they take that back', async () => {
    const id = await seeded('awaiting_review');
    await step(id, 'mark_submitted_manually', { reason: 'extension_observed' });
    expect(await sentAt(id)).toEqual(await eventAt(id, 'mark_submitted_manually'));
    await step(id, 'undo_observed_submit');
    expect(await sentAt(id)).toBeNull();
  });
});
