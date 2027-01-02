import { createTestDatabase, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NOT_A_QUEUE, STAFF_TASK_KINDS } from '@autopilot/contracts';

describe.skipIf(process.env['DATABASE_URL'] === undefined)('staff queue producers (T-860)', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });

  it('T-860 AC 1: every staff list in the database is a queue kind or says why it is not', async () => {
    const res = await db.pool.query<{ proname: string }>(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname LIKE 'support\\_%' AND p.proretset
        ORDER BY 1`,
    );
    const sources = new Set(STAFF_TASK_KINDS.map((k) => k.source));
    const unlisted = res.rows
      .map((r) => r.proname)
      .filter((n) => !sources.has(n) && !NOT_A_QUEUE.includes(n));
    expect(unlisted).toEqual([]);
    for (const s of sources) expect(res.rows.map((r) => r.proname)).toContain(s);
  });
});
