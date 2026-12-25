/**
 * T-405 field_mappings cache: workers record a machine mapping once per signature and never
 * overwrite it; the app role can only read; lookups return the intent key and review state.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {} from './client.js';
import { lookupFieldMappings, recordFieldMapping } from './field-mappings.js';
import { withSystemTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  sqlState,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
describe.skipIf(DATABASE_URL === undefined)('T-405 field_mappings', () => {
  let tdb: TestDatabase;
  const user = randomUUID();
  const req = {
    scope: 'application_runner' as const,
    userId: user,
    reason: 'plan',
    trace: testTraceOrigin(),
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      'wos_fm',
      'fm@example.test',
    ]);
    await tdb.pool.query(
      "INSERT INTO question_intents (key, version, label) VALUES ('how_did_you_hear', 1, 'Source'), ('remote_preference', 1, 'Remote')",
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('records once per signature and never overwrites', async () => {
    const wdb = await loginDatabase(tdb, 'worker');
    const sig = 'greenhouse:v1:single:how did you hear about us:abcd1234';
    await withSystemTx(wdb, req, async (tx) => {
      expect(
        await recordFieldMapping(tx, {
          signature: sig,
          intentKey: 'how_did_you_hear',
          method: 'lexicon',
          confidence: 0.97,
        }),
      ).toBe(true);
      expect(
        await recordFieldMapping(tx, {
          signature: sig,
          intentKey: 'remote_preference',
          method: 'model',
          confidence: 0.99,
        }),
      ).toBe(false);
      expect(
        await recordFieldMapping(tx, {
          signature: 'other',
          intentKey: 'no_such_intent',
          method: 'model',
          confidence: 0.9,
        }),
      ).toBe(false);
      expect(await lookupFieldMappings(tx, [sig, 'missing', sig])).toEqual([
        {
          signature: sig,
          intentKey: 'how_did_you_hear',
          confidence: 0.97,
          method: 'lexicon',
          evidenceCount: 0,
          reviewed: false,
        },
      ]);
    });
  });

  it('rejects out-of-range confidence', async () => {
    const wdb = await loginDatabase(tdb, 'worker');
    await expect(
      withSystemTx(wdb, req, (tx) =>
        recordFieldMapping(tx, {
          signature: 's',
          intentKey: 'how_did_you_hear',
          method: 'model',
          confidence: 1.5,
        }),
      ),
    ).rejects.toThrow(RangeError);
  });

  it('the app role can read but not write the shared cache (TM-LLM-06)', async () => {
    const state = await asRole(tdb.pool, 'autopilot_app', user, async (c) => {
      await c.query('SELECT count(*) FROM field_mappings');
      return sqlState(c, "INSERT INTO field_mappings (signature, value_rule) VALUES ('x', '{}')");
    });
    expect(state).toBe('42501');
  });
});
