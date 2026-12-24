/**
 * T-806 (F-31), real Postgres: with the pool exhausted, a connection request fails within the
 * configured wait with a typed `unavailable` error, the wait is observed as a timeout, and a
 * released connection is handed out again with an `ok` observation.
 */
import { AppError } from '@autopilot/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from './client.js';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';
import { observePoolWait, type PoolWaitOutcome } from './pool-wait.js';

describe.skipIf(DATABASE_URL === undefined)('T-806 pool acquire timeout', () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await createTestDatabase({ migrate: false });
  });
  afterAll(async () => {
    await tdb.drop();
  });
  afterEach(() => {
    observePoolWait(null);
  });

  it('T-806 AC 3: fails fast with an unavailable error and records the timeout', async () => {
    const seen: { outcome: PoolWaitOutcome; waitMs: number }[] = [];
    observePoolWait((outcome, waitMs) => seen.push({ outcome, waitMs }));
    const pool = createPool({
      connectionString: await tdb.loginUrl('app'),
      max: 1,
      acquireTimeoutMs: 300,
    });
    try {
      const held = await pool.connect();
      const started = Date.now();
      const err = await pool.connect().then(
        () => null,
        (e: unknown) => e,
      );
      const waited = Date.now() - started;
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('unavailable');
      expect(waited).toBeGreaterThanOrEqual(250);
      expect(waited).toBeLessThan(2000);
      expect(seen.filter((s) => s.outcome === 'timeout')).toHaveLength(1);
      expect(seen.find((s) => s.outcome === 'timeout')?.waitMs).toBeGreaterThanOrEqual(250);

      held.release();
      const again = await pool.connect();
      again.release();
      expect(seen.at(-1)?.outcome).toBe('ok');
    } finally {
      await pool.end();
    }
  });
});
