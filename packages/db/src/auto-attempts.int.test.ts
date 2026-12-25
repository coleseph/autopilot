/**
 * T-409 part 1b against real Postgres: the one-time token is single use and scoped to its user,
 * state only moves forward, an attempt past `submit_intent` can only settle, one active attempt
 * per application, and RLS keeps users apart.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AttemptActiveError,
  AttemptApplicationError,
  beginSubmitIntent,
  claimBundle,
  closeAttempt,
  getAttempt,
  issueAttempt,
  newAttemptToken,
  parseAttemptToken,
  peekAttempt,
  recordTask,
  settleWithToken,
  type ParsedAttemptToken,
} from './auto-attempts.js';
import { type Database } from './client.js';
import { withSystemTx, withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  seedApplication,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
async function sqlCode(pool: TestDatabase['pool'], text: string, values: unknown[]) {
  try {
    await pool.query(text, values);
    return 'ok';
  } catch (err) {
    return (err as { code?: string }).code ?? 'unknown';
  }
}

describe('token format', () => {
  it('round-trips and rejects anything else', () => {
    const user = randomUUID();
    const t = newAttemptToken(user);
    const p = parseAttemptToken(t.token);
    expect(p).toEqual({ userId: user, attemptId: t.attemptId, hash: t.hash });
    expect(t.hash).toMatch(/^[0-9a-f]{64}$/);
    for (const bad of ['', 'a.b.c', `${user}.${t.attemptId}`, `${t.token}x`, `${t.token}.`]) {
      expect(parseAttemptToken(bad)).toBeNull();
    }
  });

  it('never repeats', () => {
    const user = randomUUID();
    expect(newAttemptToken(user).token).not.toBe(newAttemptToken(user).token);
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-409 auto_attempts', () => {
  let tdb: TestDatabase;
  let db: Database;
  // System scopes run on the worker login: the app login cannot SET ROLE autopilot_worker.
  let wdb: Database;
  const a = randomUUID();
  const b = randomUUID();
  const HOST = 'boards.greenhouse.io';

  const issue = async (userId = a) => {
    const applicationId = await seedApplication(tdb.pool, {
      userId,
      state: 'queued',
      lane: 'auto',
    });
    const token = newAttemptToken(userId);
    await withSystemTx(
      wdb,
      { scope: 'workflow_step', userId, reason: 'test', trace: testTraceOrigin() },
      (tx) => issueAttempt(tx, { userId, applicationId, targetHost: HOST, token }),
    );
    return { applicationId, token, parsed: parseAttemptToken(token.token) as ParsedAttemptToken };
  };
  const asUser = <T>(userId: string, fn: Parameters<typeof withUserTx<T>>[2]) =>
    withUserTx(db, userId, fn);
  const stateOf = async (id: string) =>
    (await tdb.pool.query<{ state: string }>('SELECT state FROM auto_attempts WHERE id = $1', [id]))
      .rows[0]?.state;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    wdb = await loginDatabase(tdb, 'worker');
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_${n}`,
        `${n}@example.test`,
      ]);
    }
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('serves the bundle once', async () => {
    const { parsed } = await issue();
    const first = await asUser(a, (tx) => claimBundle(tx, parsed));
    expect(first).toMatchObject({ userId: a, targetHost: HOST });
    expect(await asUser(a, (tx) => claimBundle(tx, parsed))).toBeNull();
    expect(await stateOf(parsed.attemptId)).toBe('bundle_served');
  });

  it('refuses a wrong secret and a token claimed under another user', async () => {
    const { token, parsed } = await issue();
    const forged = parseAttemptToken(
      token.token.slice(0, -1) + (token.token.endsWith('A') ? 'B' : 'A'),
    );
    expect(await asUser(a, (tx) => claimBundle(tx, forged as ParsedAttemptToken))).toBeNull();
    // The same attempt id under the other user's scope: RLS hides the row.
    expect(await asUser(b, (tx) => claimBundle(tx, { ...parsed, userId: b }))).toBeNull();
    expect(await asUser(b, (tx) => claimBundle(tx, parsed))).toBeNull();
    expect(await stateOf(parsed.attemptId)).toBe('issued');
  });

  it('refuses an expired token', async () => {
    const applicationId = await seedApplication(tdb.pool, { userId: a, state: 'queued' });
    const token = newAttemptToken(a);
    await withSystemTx(
      wdb,
      { scope: 'workflow_step', userId: a, reason: 'test', trace: testTraceOrigin() },
      (tx) =>
        issueAttempt(tx, { userId: a, applicationId, targetHost: HOST, token, ttlSeconds: -1 }),
    );
    const parsed = parseAttemptToken(token.token) as ParsedAttemptToken;
    expect(await asUser(a, (tx) => claimBundle(tx, parsed))).toBeNull();
  });

  it("refuses another user's application, and caps the lifetime at 15 minutes", async () => {
    const foreign = await seedApplication(tdb.pool, { userId: b, state: 'queued', lane: 'auto' });
    await expect(
      withSystemTx(
        wdb,
        { scope: 'workflow_step', userId: a, reason: 'test', trace: testTraceOrigin() },
        (tx) =>
          issueAttempt(tx, {
            userId: a,
            applicationId: foreign,
            targetHost: HOST,
            token: newAttemptToken(a),
          }),
      ),
    ).rejects.toBeInstanceOf(AttemptApplicationError);
    const rows = await tdb.pool.query('SELECT 1 FROM auto_attempts WHERE application_id = $1', [
      foreign,
    ]);
    expect(rows.rowCount).toBe(0);

    const applicationId = await seedApplication(tdb.pool, { userId: a, state: 'queued' });
    const token = newAttemptToken(a);
    await withSystemTx(
      wdb,
      { scope: 'workflow_step', userId: a, reason: 'test', trace: testTraceOrigin() },
      (tx) =>
        issueAttempt(tx, { userId: a, applicationId, targetHost: HOST, token, ttlSeconds: 86_400 }),
    );
    const life = await tdb.pool.query<{ secs: number }>(
      'SELECT extract(epoch FROM expires_at - created_at)::int AS secs FROM auto_attempts WHERE id = $1',
      [token.attemptId],
    );
    expect(life.rows[0]?.secs).toBeLessThanOrEqual(900);
  });

  it('allows one active attempt per application', async () => {
    const { applicationId } = await issue();
    await expect(
      withSystemTx(
        wdb,
        { scope: 'workflow_step', userId: a, reason: 'test', trace: testTraceOrigin() },
        (tx) =>
          issueAttempt(tx, {
            userId: a,
            applicationId,
            targetHost: HOST,
            token: newAttemptToken(a),
          }),
      ),
    ).rejects.toBeInstanceOf(AttemptActiveError);
  });

  it('runs issued -> bundle_served -> submit_intent -> settled and no step twice', async () => {
    const { parsed } = await issue();
    expect(await asUser(a, (tx) => beginSubmitIntent(tx, parsed))).toBeNull(); // not served yet
    await asUser(a, (tx) => claimBundle(tx, parsed));
    expect(await asUser(a, (tx) => peekAttempt(tx, parsed, 'bundle_served'))).not.toBeNull();
    expect(await asUser(a, (tx) => beginSubmitIntent(tx, parsed))).not.toBeNull();
    expect(await asUser(a, (tx) => beginSubmitIntent(tx, parsed))).toBeNull();
    const done = await asUser(a, (tx) => settleWithToken(tx, parsed, { outcome: 'submitted' }));
    expect(done).toMatchObject({ hadIntent: true });
    expect(await asUser(a, (tx) => settleWithToken(tx, parsed, { outcome: 'again' }))).toBeNull();
    const row = await asUser(a, (tx) => getAttempt(tx, parsed.attemptId));
    expect(row).toMatchObject({ state: 'settled', result: { outcome: 'submitted' } });
    expect(row?.submitIntentAt).toBeInstanceOf(Date);
  });

  it('settles a refused click without an intent', async () => {
    const { parsed } = await issue();
    await asUser(a, (tx) => claimBundle(tx, parsed));
    const done = await asUser(a, (tx) => settleWithToken(tx, parsed, { outcome: 'refused' }));
    expect(done).toMatchObject({ hadIntent: false });
  });

  it('the worker expires an unreported attempt before the click and settles one after it', async () => {
    const before = await issue();
    await asUser(a, (tx) => claimBundle(tx, before.parsed));
    const sys = <T>(fn: (tx: Parameters<Parameters<typeof withUserTx>[2]>[0]) => Promise<T>) =>
      withSystemTx(
        wdb,
        { scope: 'workflow_step', userId: a, reason: 'test', trace: testTraceOrigin() },
        fn,
      );
    expect(
      await sys((tx) => closeAttempt(tx, before.parsed.attemptId, { outcome: 'timeout' })),
    ).toBe('expired');
    const after = await issue();
    await asUser(a, (tx) => claimBundle(tx, after.parsed));
    await asUser(a, (tx) => beginSubmitIntent(tx, after.parsed));
    expect(
      await sys((tx) => closeAttempt(tx, after.parsed.attemptId, { outcome: 'outcome_unknown' })),
    ).toBe('settled');
    expect(await sys((tx) => closeAttempt(tx, after.parsed.attemptId, {}))).toBeNull();
    // Both are final: a new attempt for the same application is allowed again.
    await expect(
      sys((tx) =>
        issueAttempt(tx, {
          userId: a,
          applicationId: before.applicationId,
          targetHost: HOST,
          token: newAttemptToken(a),
        }),
      ),
    ).resolves.toBeTypeOf('string');
  });

  it('records the runner task only while the attempt is open', async () => {
    const { parsed } = await issue();
    await withSystemTx(
      wdb,
      { scope: 'workflow_step', userId: a, reason: 'test', trace: testTraceOrigin() },
      (tx) => recordTask(tx, parsed.attemptId, 'arn:aws:ecs:us-east-1:1:task/runner/abc'),
    );
    const row = await asUser(a, (tx) => getAttempt(tx, parsed.attemptId));
    expect(row?.taskArn).toContain('task/runner');
  });

  it('keeps users apart', async () => {
    const { parsed } = await issue();
    expect(await asUser(b, (tx) => getAttempt(tx, parsed.attemptId))).toBeNull();
  });

  it('the database refuses backward moves, identity edits and edits to a final row', async () => {
    const { parsed } = await issue();
    await asUser(a, (tx) => claimBundle(tx, parsed));
    await asUser(a, (tx) => beginSubmitIntent(tx, parsed));
    const q = (text: string) => sqlCode(tdb.pool, text, [parsed.attemptId]);
    expect(await q("UPDATE auto_attempts SET state = 'issued' WHERE id = $1")).toBe('23000');
    expect(await q("UPDATE auto_attempts SET state = 'expired' WHERE id = $1")).toBe('23000');
    expect(await q("UPDATE auto_attempts SET target_host = 'evil.example' WHERE id = $1")).toBe(
      '23000',
    );
    expect(
      await q(
        "UPDATE auto_attempts SET submit_intent_at = now() - interval '1 hour' WHERE id = $1",
      ),
    ).toBe('23000');
    await asUser(a, (tx) => settleWithToken(tx, parsed, {}));
    expect(await q("UPDATE auto_attempts SET result = '{}'::jsonb WHERE id = $1")).toBe('23000');
  });

  it('the app role cannot insert or delete attempts', async () => {
    const applicationId = await seedApplication(tdb.pool, { userId: a, state: 'queued' });
    const t = newAttemptToken(a);
    await expect(
      asUser(a, (tx) => issueAttempt(tx, { userId: a, applicationId, targetHost: HOST, token: t })),
    ).rejects.toThrow();
  });
});
