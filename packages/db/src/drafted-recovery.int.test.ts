/**
 * T-956 part 6 (migration `t956_drafted_recovery`) on real Postgres 16: `app_stuck_drafted_applications` lists the
 * applications of any user left in `drafted` with no workflow row still to run, ids only, only
 * inside system scope `drafted_recovery`, and opens nothing else to the worker.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asRole, createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';
import { TEST_TERMS_FLAGS } from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-956 stuck drafted applications (definer)', () => {
  let tdb: TestDatabase;
  let job = '';
  const ann = randomUUID();
  const bob = randomUUID();
  const one = async (text: string, args: unknown[] = []): Promise<string> =>
    (await tdb.pool.query<{ id: string }>(text, args)).rows[0]?.id ?? '';

  /** An application in `state`, last changed `minutes` ago, waiting until `sendAfter` minutes from now. */
  const app = async (
    user: string,
    minutes: number,
    state = 'drafted',
    sendAfter: number | null = null,
  ) => {
    const id = await one(
      "INSERT INTO applications (user_id, state, lane, ats, job_id) VALUES ($1, 'queued', 'one_tap', 'greenhouse', $2) RETURNING id",
      [user, job],
    );
    // Only a session that bypasses the guard triggers can set a state and a past time directly.
    const c = await tdb.pool.connect();
    try {
      await c.query('SET session_replication_role = replica');
      await c.query(
        `UPDATE applications SET state = $2, updated_at = now() - make_interval(mins => $3),
                send_after = now() + make_interval(mins => $4) WHERE id = $1`,
        [id, state, minutes, sendAfter],
      );
    } finally {
      await c.query('SET session_replication_role = DEFAULT');
      c.release();
    }
    return id;
  };
  const row = (user: string, application: string, topic: string, status = 'pending') =>
    one(
      `INSERT INTO outbox (user_id, topic, payload, idempotency_key, status)
       VALUES ($1::uuid, $2, jsonb_build_object('applicationId', $3::text, 'userId', $1::uuid::text), $4, $5)
       RETURNING id`,
      [user, topic, application, randomUUID(), status],
    );
  const list = (
    age: number | null = 30,
    limit: number | null = 100,
    scope: string | null = 'drafted_recovery',
    userId: string | null = null,
  ) =>
    asRole(tdb.pool, 'autopilot_worker', userId, async (c) => {
      if (scope !== null) await c.query("SELECT set_config('app.system_scope', $1, true)", [scope]);
      const r = await c.query<Record<string, string>>(
        'SELECT * FROM app_stuck_drafted_applications($1, $2)',
        [age, limit],
      );
      return r.rows;
    });
  const ids = async (...args: Parameters<typeof list>) =>
    (await list(...args)).map((r) => r['application_id']);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    for (const [id, n] of [
      [ann, 'ann'],
      [bob, 'bob'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    job = await one(
      "INSERT INTO jobs (title, terms_flags, content_hash) VALUES ('Engineer', $1::jsonb, 'h-stuck') RETURNING id",
      [JSON.stringify(TEST_TERMS_FLAGS)],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('finds drafted applications of two users with nothing pending, oldest first, two ids only', async () => {
    const older = await app(bob, 120);
    const stuck = await app(ann, 60);
    // Not stuck: changed a moment ago, another state, or waiting for a later day.
    await app(ann, 5);
    await app(bob, 60, 'awaiting_review');
    await app(ann, 60, 'drafted', 600);
    // Not stuck: a workflow row can still start (bob's), also a delayed one.
    const waiting = await app(bob, 60);
    const pending = await row(bob, waiting, 'workflow.prepare_answers');
    const drafting = await app(ann, 60);
    await row(ann, drafting, 'workflow.draft');
    // Rows that hide nothing: another topic, another application, another user's row naming it.
    await row(ann, stuck, 'notify.needs_you');
    await row(bob, stuck, 'workflow.prepare_answers');
    await row(bob, older, 'workflow.prepare_answers', 'delivered');

    expect(await list()).toEqual([
      { user_id: bob, application_id: older },
      { user_id: ann, application_id: stuck },
    ]);
    // A dead row is one of the two cases the function exists for; a delivered one hides nothing.
    await tdb.pool.query("UPDATE outbox SET status = 'dead' WHERE id = $1", [pending]);
    expect(await ids()).toEqual([older, stuck, waiting]);
    await tdb.pool.query("UPDATE outbox SET status = 'delivered' WHERE id = $1", [pending]);
    expect(await ids()).toEqual([older, stuck, waiting]);
  });

  it('measures the age from the later of the last change and the deferred day, and clamps both arguments', async () => {
    const before = await ids();
    // Deferred to 20 minutes ago: stuck for 20 minutes, whatever its last change.
    const deferred = await app(ann, 600, 'drafted', -20);
    expect(await ids()).toEqual(before);
    expect(await ids(15)).toContain(deferred);
    // Under 15 minutes is never stuck, whatever the caller asks for.
    const fresh = await app(ann, 10);
    for (const age of [0, -5, 1, null]) expect(await ids(age)).not.toContain(fresh);
    // The limit is clamped to 1..1000 and takes the oldest.
    expect(await ids(30, 0)).toEqual(before.slice(0, 1));
    expect(await ids(30, -3)).toEqual(before.slice(0, 1));
    expect(await ids(30, 2)).toEqual(before.slice(0, 2));
    expect(await ids(30, 1_000_000)).toEqual(before);
    expect(await ids(30, null)).toEqual(before);
  });

  it('refuses every caller outside system scope drafted_recovery', async () => {
    await expect(list(30, 10, null)).rejects.toThrow(/system scope drafted_recovery/u);
    await expect(list(30, 10, 'job_closure')).rejects.toThrow(/system scope drafted_recovery/u);
    await expect(list(30, 10, 'workflow_step', ann)).rejects.toThrow(
      /system scope drafted_recovery/u,
    );
    await expect(list(30, 10, 'drafted_recovery', ann)).rejects.toThrow(
      /system scope drafted_recovery/u,
    );
    await expect(
      asRole(tdb.pool, 'autopilot_app', null, (c) =>
        c.query('SELECT * FROM app_stuck_drafted_applications(30, 10)'),
      ),
    ).rejects.toThrow(/permission denied/u);
  });

  it('leaves applications and outbox closed to the worker, also after a call and with the gate forged', async () => {
    const count = (table: string, forge: boolean) =>
      asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
        await c.query("SELECT set_config('app.system_scope', 'drafted_recovery', true)");
        expect(
          (await c.query('SELECT * FROM app_stuck_drafted_applications(30, 10)')).rowCount,
        ).toBeGreaterThan(0);
        const gate = await c.query<{ g: string }>(
          "SELECT current_setting('app.drafted_recovery', true) AS g",
        );
        expect(gate.rows[0]?.g ?? '').toBe('');
        if (forge) await c.query("SELECT set_config('app.drafted_recovery', 'on', true)");
        return (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.n;
      });
    for (const forge of [false, true]) {
      expect(await count('applications', forge)).toBe(0);
      expect(await count('outbox', forge)).toBe(0);
    }
  });
});
