/** T-713 part 3 over Postgres: a batch takes one 25-hour shared hold and settles at the batch price. */
import { allowAllConsent } from '../testing.js';
import { type DataAccessHandle } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createDbBudget, createDbSharedCache } from '../db-budget.js';
import { createFakeBatchTransport } from '../fake-batch.js';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { costMicros } from '../models.js';
import { publicRoute, reply, USAGE } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('T-713 database batch holds', () => {
  let tdb: TestDatabase;
  let data: DataAccessHandle;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = await loginDataAccess(tdb, 'worker', { max: 6 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('holds once for 25 hours, caps open batches at two, and settles the batch-priced cost', async () => {
    const batch = createFakeBatchTransport(() => Promise.resolve(reply({ knockouts: ['x'] })));
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: { kind: 'replay', batch, send: () => Promise.reject(new Error('no')) },
      ledger: createMemoryLedger(),
      budget: createDbBudget(data),
      cache: createDbSharedCache(data),
    });
    const send = (tag: string) =>
      gateway.submitBatch(publicRoute, [
        { key: 'a', input: { description: `posting ${tag} one` } },
        { key: 'b', input: { description: `posting ${tag} two` } },
      ]);
    const first = await send('x');
    const second = await send('y');
    await expect(send('z')).rejects.toMatchObject({ code: 'over_budget' });
    const open = await tdb.pool.query<{ batch: boolean; secs: number }>(
      `SELECT batch, extract(epoch FROM expires_at - now())::int AS secs
         FROM llm_reservations WHERE state = 'open'`,
    );
    expect(open.rows).toHaveLength(2);
    expect(open.rows.every((r) => r.batch && r.secs > 24 * 3600)).toBe(true);

    const handle = first.handle;
    if (handle === null) throw new Error('no handle');
    batch.finish(handle.batchId);
    const done = await gateway.collectBatch(publicRoute, handle);
    if (done.state !== 'ended') throw new Error('not ended');
    const each = costMicros(publicRoute.model, USAGE, { batch: true });
    expect(done.costUsdMicros).toBe(2 * each);
    const spent = await tdb.pool.query<{ spent_micros: string }>(
      "SELECT spent_micros FROM llm_spend_days WHERE route = 'extractKnockouts' AND user_id IS NULL",
    );
    expect(Number(spent.rows[0]?.spent_micros)).toBe(2 * each);
    // The results are in the shared cache: the same posting is now a hit with no new hold.
    const again = await gateway.run(
      publicRoute,
      { userId: null },
      { description: 'posting x one' },
    );
    expect(again.cacheHit).toBe(true);
    // Collecting freed a slot: a third batch is allowed.
    expect((await send('w')).handle).not.toBeNull();
    expect(second.handle).not.toBeNull();
  });
});
