/**
 * T-728 gap: nothing seeded the Question Intent Library, so on a fresh database question_intents was
 * empty and every field became an unknown_question item. The scheduled job `intents.seed_catalog`
 * runs under a real worker login (member of autopilot_worker only, no superuser): an empty database
 * plus one run gives every taxonomy intent and its lexicon, and a second run changes nothing.
 */
import { TAXONOMY } from '@autopilot/intents';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import type { DataAccess } from '@autopilot/db';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runIntentSeed } from './seed.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('intents.seed_catalog on the worker login', () => {
  let tdb: TestDatabase;
  let data: DataAccess & { close(): Promise<void> };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 2 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  const counts = async (): Promise<{ intents: number; lexicon: number }> => {
    const i = await tdb.pool.query<{ n: string }>('SELECT count(*) AS n FROM question_intents');
    const l = await tdb.pool.query<{ n: string }>('SELECT count(*) AS n FROM intent_lexicon');
    return { intents: Number(i.rows[0]?.n), lexicon: Number(l.rows[0]?.n) };
  };

  it('seeds an empty catalog, then a second run changes nothing', async () => {
    expect(await counts()).toEqual({ intents: 0, lexicon: 0 });
    const first = await runIntentSeed({ data });
    expect(first.inserted).toBe(TAXONOMY.length);
    const after = await counts();
    expect(after.intents).toBe(TAXONOMY.length);
    expect(after.lexicon).toBeGreaterThan(0);
    const second = await runIntentSeed({ data });
    expect(second.inserted).toBe(0);
    expect(await counts()).toEqual(after);
  });

  it('is done in the intent_catalog scope as the worker role and says so in the audit trail', async () => {
    const { rows } = await tdb.pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM audit_events WHERE action = 'system_scope.use' AND target_id = 'intent_catalog'",
    );
    expect(Number(rows[0]?.n)).toBeGreaterThanOrEqual(2);
  });
});
