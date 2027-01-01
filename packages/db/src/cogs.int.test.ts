/**
 * T-508 COGS report (real Postgres 16): runs as the analytics role, read-only, aggregates only,
 * groups under MIN_GROUP users dropped, and no identifier in the output.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadCogsReport, MIN_GROUP, TRANSCRIBE_USD_PER_MINUTE, withAnalyticsTx } from './cogs.js';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';
import { sql } from 'drizzle-orm';

const FROM = new Date('2026-11-01T00:00:00Z');
const TO = new Date('2026-12-01T00:00:00Z');
const IN = '2026-11-15T12:00:00Z';

describe.skipIf(DATABASE_URL === undefined)('T-508 COGS report', () => {
  let tdb: TestDatabase;
  let url: string;
  const ids: string[] = [];
  const q = (text: string, args: unknown[] = []) => tdb.pool.query(text, args);

  /** One user with one submitted application whose trace cost `micros`. */
  const seed = async (lane: string, micros: number) => {
    const user = randomUUID();
    ids.push(user);
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user.slice(0, 8)}`,
      `${user.slice(0, 8)}@x.test`,
    ]);
    const app = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, 'matched', $2, 'greenhouse') RETURNING id",
        [user, lane],
      )
    ).rows[0]?.id as string;
    ids.push(app);
    const trace = randomUUID().replaceAll('-', '');
    ids.push(trace);
    await q(
      `INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor, trace_id, created_at)
       VALUES ($1, $2, 'submitting', 'submitted', 'submit_succeeded', $3, $4, $5)`,
      [user, app, `user:${user}`, trace, IN],
    );
    await q(
      `INSERT INTO llm_calls (user_id, route, cost_usd_micros, trace_id, created_at)
       VALUES ($1, 'draft', $2, $3, $4), ($1, 'embed', 100, NULL, $4)`,
      [user, micros, trace, IN],
    );
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    url = new URL(`/${tdb.name}`, DATABASE_URL).href;
    for (let i = 0; i < MIN_GROUP + 2; i += 1) await seed('one_tap', (i + 1) * 10_000);
    for (let i = 0; i < 3; i += 1) await seed('auto', 1_000_000); // below MIN_GROUP: dropped
    await q(
      "INSERT INTO llm_calls (user_id, route, cost_usd_micros, created_at) VALUES (NULL, 'enrich', 2500000, $1)",
      [IN],
    );
  }, 60_000);
  afterAll(async () => {
    await tdb.drop();
  });

  it('reports groups of at least MIN_GROUP users and nothing that identifies anyone', async () => {
    const r = await withAnalyticsTx({ connectionString: url }, (tx) =>
      loadCogsReport(tx, { from: FROM, to: TO }),
    );
    expect(r.perApplication).toEqual([
      {
        lane: 'one_tap',
        ats: 'greenhouse',
        applications: 12,
        users: 12,
        p50Usd: 0.065,
        p90Usd: 0.109,
        p95Usd: 0.1145,
        meanUsd: 0.065,
      },
    ]);
    expect(r.perUserMonth).toHaveLength(1);
    expect(r.perUserMonth[0]).toMatchObject({ month: '2026-11', users: 15, embedMeanUsd: 0.0001 });
    expect(r.sharedLlmUsd).toBe(2.5);
    const text = JSON.stringify(r);
    for (const id of ids) expect(text).not.toContain(id);
    expect(TRANSCRIBE_USD_PER_MINUTE).toBeGreaterThan(0);
  });

  it('is read-only and cannot see columns the analytics role was not granted', async () => {
    const write = withAnalyticsTx({ connectionString: url }, (tx) =>
      tx.execute(sql`INSERT INTO llm_calls (route) VALUES ('x')`),
    );
    await expect(write).rejects.toThrow();
    const email = withAnalyticsTx({ connectionString: url }, (tx) =>
      tx.execute(sql`SELECT email FROM users LIMIT 1`),
    );
    await expect(email).rejects.toThrow();
  });
});
