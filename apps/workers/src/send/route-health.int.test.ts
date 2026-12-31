/**
 * T-959 part 2 (AC 3): the daily `send.route_health` job closes a system whose automatic sends
 * drop clearly below hand sends, leaves a healthy one alone, records every route, and throws when
 * a route fails so the scheduler marks the run as failed. Real Postgres.
 */
import { randomUUID } from 'node:crypto';
import type { DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { createLogger } from '@autopilot/observability';
import { captureLogs, originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runRouteHealth } from './route-health.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('T-959 send route health job', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const owner = randomUUID();
  const users = Array.from({ length: 5 }, () => randomUUID());
  const q = (text: string, values: unknown[] = []) => tdb.pool.query(text, values);

  /** `n` sends on `ats` four days ago, `confirmed` of them with an employer email. */
  async function sends(ats: string, arm: 'auto' | 'hand', n: number, confirmed: number) {
    const { rows } = await q(
      `INSERT INTO applications (user_id, lane, ats, state, submitted_at)
       SELECT ($1::uuid[])[1 + (g % 5)], $2, $3, 'queued', now() - interval '96 hours'
         FROM generate_series(1, $4::int) g RETURNING id`,
      [users, arm === 'auto' ? 'auto' : 'one_tap', ats, n],
    );
    const ids = (rows as { id: string }[]).map((r) => r.id);
    if (arm === 'auto')
      await q(
        `INSERT INTO auto_attempts (user_id, application_id, token_hash, target_host, state, result, settled_at, expires_at)
         SELECT user_id, id, $2, 'boards.example', 'settled', '{"outcome":"submitted"}', now() - interval '96 hours', now()
           FROM applications WHERE id = ANY ($1::uuid[])`,
        [ids, 'c'.repeat(64)],
      );
    await q(
      `INSERT INTO email_events (user_id, linked_application_id, category, method, received_at)
       SELECT user_id, id, 'auto_ack', 'rule', now() - interval '90 hours' FROM applications WHERE id = ANY ($1::uuid[])`,
      [ids.slice(0, confirmed)],
    );
  }

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 2 });
    for (const [i, id] of [owner, ...users].entries()) {
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${i}`,
        `w${i}@x.test`,
      ]);
      await q("INSERT INTO gmail_connections (user_id, email, status) VALUES ($1, $2, 'active')", [
        id,
        `m${i}@x.test`,
      ]);
    }
    // Fixture only: an owner pilot on greenhouse and lever runners, as a staff session would set.
    await q("INSERT INTO send_pilot_owner (pilot_user_id, set_by) VALUES ($1, 'support:test')", [
      owner,
    ]);
    await q(
      "UPDATE send_routes SET audience = 'owner' WHERE route = 'runner' AND ats IN ('greenhouse', 'lever')",
    );
    await sends('greenhouse', 'auto', 150, 45); // 30%
    await sends('greenhouse', 'hand', 150, 90); // 60%
    await sends('lever', 'auto', 150, 90); // 60%
    await sends('lever', 'hand', 150, 90); // 60%
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-959 AC 3: closes the system whose confirmations dropped and leaves the healthy one alone', async () => {
    const logs = captureLogs();
    const log = createLogger({
      service: 'workers',
      env: 'test',
      version: 't',
      destination: logs.stream,
    });
    const summary = await runRouteHealth({ data, log });
    expect(summary).toEqual({
      'greenhouse:runner': 'close',
      'greenhouse:extension': 'already_closed',
      'lever:runner': 'no_change',
      'lever:extension': 'already_closed',
      'ashby:runner': 'already_closed',
      'ashby:extension': 'already_closed',
      'autopilot:in_app': 'already_closed',
    });
    const routes = await q(
      "SELECT ats, audience, closed_reason FROM send_routes WHERE route = 'runner' ORDER BY ats",
    );
    expect(routes.rows).toEqual([
      { ats: 'ashby', audience: 'nobody', closed_reason: null },
      { ats: 'greenhouse', audience: 'nobody', closed_reason: 'confirmations_dropped' },
      { ats: 'lever', audience: 'owner', closed_reason: null },
    ]);
    expect((await q('SELECT count(*)::int AS n FROM send_route_health')).rows[0]).toEqual({ n: 7 });
    const closed = logs.lines().filter((l) => l['outcome'] === 'close');
    expect(closed.map((l) => l['route'])).toEqual(['greenhouse:runner']);
    expect(logs.raw()).not.toContain(owner);
    // A second run the same day changes nothing.
    expect(Object.values(await runRouteHealth({ data, log }))).toEqual(
      Array(7).fill('already_recorded'),
    );
  });

  it('throws when a route fails, after trying every route', async () => {
    const logs = captureLogs();
    const log = createLogger({
      service: 'workers',
      env: 'test',
      version: 't',
      destination: logs.stream,
    });
    const stale = new Date(Date.now() - 5 * 86_400_000);
    await expect(runRouteHealth({ data, log, now: () => stale })).rejects.toThrow(/7 route/);
    expect(logs.lines().filter((l) => l['level'] === 50 || l['level'] === 'error')).toHaveLength(7);
  });
});
