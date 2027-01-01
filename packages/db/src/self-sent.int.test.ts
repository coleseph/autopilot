/** T-1021 on real Postgres: "I sent it myself" from each state, the undo, and the race with the click. */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyTransition } from './applications.js';
import { type Database } from './client.js';
import { placesTakenToday } from './daily-places.js';
import { markSentByPerson, SelfSentRefusedError } from './self-sent.js';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  insertTestSnapshot,
  loginDatabase,
  seedApplication,
  type TestDatabase,
} from './__tests__/db.js';

const trace = testTraceOrigin();

describe.skipIf(DATABASE_URL === undefined)('T-1021 I sent it myself', () => {
  let tdb: TestDatabase;
  let db: Database;
  const user = randomUUID();
  const actor = `user:${user}` as const;

  const stateOf = async (id: string) =>
    (
      await tdb.pool.query<{ state: string; lane: string | null; sent: boolean }>(
        'SELECT state, lane, submitted_at IS NOT NULL AS sent FROM applications WHERE id = $1',
        [id],
      )
    ).rows[0];
  const app = async (state: string, lane = 'one_tap') => {
    const id = await seedApplication(tdb.pool, { userId: user, state, lane });
    await tdb.pool.query(
      "INSERT INTO application_drafts (user_id, application_id, resume, cover_letter, field_labels, prompt_version, cited_fact_ids) VALUES ($1,$2,'{}'::jsonb,NULL,'{}'::jsonb,'t',ARRAY[]::uuid[]) ON CONFLICT DO NOTHING",
      [user, id],
    );
    await insertTestSnapshot(tdb.pool, user, id);
    return id;
  };
  const mark = (id: string) =>
    withUserTx(db, user, (tx) => markSentByPerson(tx, { userId: user, applicationId: id, trace }));
  const undo = (id: string) =>
    withUserTx(db, user, (tx) =>
      applyTransition(tx, {
        applicationId: id,
        event: 'undo_observed_submit',
        actor,
        reason: 'user_action',
        trace,
      }),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
      user,
      'w_self',
      'self@example.test',
    ]);
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it.each([
    ['awaiting_review', 'awaiting_review'],
    ['approved', 'awaiting_review'],
    ['manual_prep', 'manual_prep'],
    ['auto_ready', 'awaiting_review'],
    ['needs_you', 'needs_you'],
  ] as const)(
    'T-1021 AC 2 and 6: marks %s as sent, counts it once, and undo returns %s',
    async (from, back) => {
      const id = await app(from, from === 'auto_ready' ? 'auto' : 'one_tap');
      await mark(id);
      expect(await stateOf(id)).toMatchObject({ state: 'submitted', sent: true });
      const reason = await tdb.pool.query<{ reason: string }>(
        "SELECT reason FROM application_events WHERE application_id = $1 AND event = 'mark_submitted_manually'",
        [id],
      );
      expect(reason.rows.map((r) => r.reason)).toEqual(['user_reported']);
      await undo(id);
      const after = await stateOf(id);
      expect(after).toMatchObject({ state: back, sent: false });
      // Undo never starts a send by itself: what waited for the cloud is now the person's own review.
      if (from === 'auto_ready') expect(after?.lane).toBe('one_tap');
    },
  );

  it('T-1021 AC 4: is refused while the application is being sent', async () => {
    const id = await app('submitting');
    await expect(mark(id)).rejects.toThrow();
    expect((await stateOf(id))?.state).toBe('submitting');
  });

  it('closes the open needs-you items and the pending press in the same transaction', async () => {
    const id = await app('needs_you');
    await tdb.pool.query(
      "INSERT INTO needs_you_items (user_id, application_id, kind, reason) VALUES ($1,$2,'application','submit_interrupted')",
      [user, id],
    );
    await mark(id);
    const open = await tdb.pool.query(
      'SELECT 1 FROM needs_you_items WHERE application_id = $1 AND resolved_at IS NULL',
      [id],
    );
    expect(open.rows).toHaveLength(0);
  });

  it('T-1021 AC 6: undo of a mark from needs_you reopens the items the mark closed, and only those', async () => {
    const id = await app('needs_you');
    await tdb.pool.query(
      "INSERT INTO needs_you_items (user_id, application_id, kind, reason) VALUES ($1,$2,'application','submit_interrupted')",
      [user, id],
    );
    await tdb.pool.query(
      "INSERT INTO needs_you_items (user_id, application_id, kind, reason, resolved_at, resolution_kind) VALUES ($1,$2,'application','draft_failed', now() - interval '1 day','done')",
      [user, id],
    );
    await mark(id);
    await undo(id);
    const open = await tdb.pool.query<{ reason: string }>(
      'SELECT reason FROM needs_you_items WHERE application_id = $1 AND resolved_at IS NULL',
      [id],
    );
    expect(open.rows.map((r) => r.reason)).toEqual(['submit_interrupted']);
  });

  it('T-1021 AC 2: mark, undo, mark again takes one place today, and none while undone', async () => {
    const one = await app('awaiting_review');
    const places = () =>
      withUserTx(db, user, (tx) =>
        placesTakenToday(tx, user, null, new Date(Date.now() - 24 * 3600_000)),
      );
    const before = await places();
    await mark(one);
    expect(await places()).toBe(before + 1);
    await undo(one);
    expect(await places()).toBe(before);
    // The API writes the snapshot again on every press; the undo removed the earlier one.
    await insertTestSnapshot(tdb.pool, user, one);
    await mark(one);
    expect(await places()).toBe(before + 1);
  });

  it('refuses a needs_you application whose item names a workflow, or that has no draft', async () => {
    const waiting = await app('needs_you');
    await tdb.pool.query(
      "INSERT INTO needs_you_items (user_id, application_id, kind, reason, workflow_id) VALUES ($1,$2,'application','draft_failed','wf-1')",
      [user, waiting],
    );
    await expect(mark(waiting)).rejects.toThrow(SelfSentRefusedError);
    expect((await stateOf(waiting))?.state).toBe('needs_you');

    const bare = await seedApplication(tdb.pool, { userId: user, state: 'needs_you' });
    await expect(mark(bare)).rejects.toMatchObject({ reason: 'no_draft' });
  });

  it('T-1021 AC 3: the mark and the click at the same moment: exactly one wins, never both', async () => {
    for (let i = 0; i < 5; i++) {
      const id = await app('auto_ready', 'auto');
      const click = withUserTx(db, user, (tx) =>
        applyTransition(tx, {
          applicationId: id,
          event: 'start_submit',
          actor: 'worker:runner',
          trace,
        }),
      );
      const report = mark(id);
      const [a, b] = await Promise.allSettled([click, report]);
      expect([a.status, b.status].filter((s) => s === 'fulfilled')).toHaveLength(1);
      const s = (await stateOf(id))?.state;
      expect(['submitting', 'submitted']).toContain(s);
      expect(s === 'submitted').toBe(b.status === 'fulfilled');
    }
  });
});
