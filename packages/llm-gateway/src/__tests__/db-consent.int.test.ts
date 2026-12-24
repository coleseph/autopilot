/**
 * T-924 follow-up (watchdog review of #541): a withdrawal that lands between two gateway calls of
 * one workflow refuses the second, on the real database port and the real worker login, even when
 * the second call would be a response-cache hit (the cache is behind the consent check).
 */
import { randomUUID } from 'node:crypto';
import { withdrawAiConsent, writeAiConsent } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createMemoryCache } from '../cache.js';
import { createDbConsent } from '../db-consent.js';
import { isLlmError } from '../errors.js';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { fakeTransport, reply, userRoute } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
/** The port takes the current version from its caller; any positive integer exercises it. */
const AI_CONSENT_VERSION = 2;

describe.skipIf(DATABASE_URL === undefined)('consent port on the real database (T-924)', () => {
  let tdb: TestDatabase;
  let data: Awaited<ReturnType<typeof loginDataAccess>>;
  const user = randomUUID();
  const input = { question: 'q', facts: [] };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    await tdb.pool.query("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_dc', $2)", [
      user,
      'dc@x.test',
    ]);
    data = await loginDataAccess(tdb, 'worker', { max: 2 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('a withdrawal between two calls of one workflow refuses the second, cached or not', async () => {
    await data.withUserTx(user, (tx) => writeAiConsent(tx, user, 'granted', AI_CONSENT_VERSION));
    const transport = fakeTransport(() => reply({ answer: 'a' }));
    const gateway = createGateway({
      consent: createDbConsent(data, { version: AI_CONSENT_VERSION }),
      transport,
      ledger: createMemoryLedger(),
      cache: createMemoryCache(),
    });
    // Call 1 runs and fills the per-user cache; call 2 would be a cache hit while granted.
    await gateway.run(userRoute, { userId: user }, input);
    await gateway.run(userRoute, { userId: user }, input);
    expect(transport.requests).toHaveLength(1);

    await data.withUserTx(user, (tx) => withdrawAiConsent(tx, user, AI_CONSENT_VERSION));

    // The identical call (a cache hit before the withdrawal) now stops at the consent check.
    const err = await gateway.run(userRoute, { userId: user }, input).catch((e: unknown) => e);
    expect(isLlmError(err, 'consent_required')).toBe(true);
    expect(transport.requests).toHaveLength(1);
  });
});
